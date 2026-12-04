#!/usr/bin/env tsx
/**
 * OUTBOUND DAILY TICK (remake belt "autonomous except the send", slice 2, slice2-plan.md §5)
 *
 *   TK01  no SOLOMON_OUTBOUND_DAILY=1 → started:false, no handler, no timer
 *   TK02  SOLOMON_OUTBOUND_DAILY=1 with autoStart:false registers the job once; a second start does not throw
 *   TK03  an ARMED, fully configured tenant gets exactly 1 recurring job at the next 05:45 local; a re-tick adds
 *         none; STOPPED, incomplete and unconfigured tenants get 0
 *   TK04  at 05:45, a healthy CRM readout + a finder + a verifier → a STAGED batch; the job moves to the next 05:45
 *   TK05  the real CRM reader: no CRM, a throwing CRM and a fallback readiness (deliverability:null) all read null
 *         and each TRIPS with "cannot see deliverability"; a healthy CRM reads its deliverability
 *   TK06  a STOPPED tenant with a due job is not tripped and its CRM is not read (the slice 1 F16 bug)
 *   TK07  a tick that arrives while a cycle is still running is skipped
 *   TK08  the tick lives outside runtime/outbound/, and index.ts starts it only through startOutboundDailyTick
 *   TK09  a DST zone (America/New_York): the day ends at the right instant and 05:45 is 05:45 on both sides of the
 *         March and November changes; a mailbox window follows the change
 *   TK10  non-US zones (Asia/Kolkata +05:30, Europe/London across BST→GMT): today, expiry and 05:45 are local;
 *         a Kolkata tenant's batch is prepared for the Kolkata date
 *   TK12  a run that died mid-way (its job left LEASED): before 2 h nothing happens; after 2 h the snapshot says
 *         it is stuck, the next tick reclaims it to the next 05:45 (outbound.daily-job.reclaimed) and the snapshot
 *         says it was lost and rescheduled, and once that run has happened the notice clears and the batch is staged
 *   TK11  no resolvable zone: `timezone` is missing, nothing is scheduled, a due job fails OUTBOUND_NOT_CONFIGURED
 *         without reading the CRM or tripping; only a zone the owner names explicitly counts on a UTC device
 *
 * Hermetic: SQLite under a temp dir, pinned outbound clock and explicit tick times (autoStart:false, no timer),
 * an in-memory finder and verifier, fake CRMs whose every call is counted (writes 0), fetch replaced by a spy (0)
 * and a socket spy for anything not loopback (0). Nothing is transmitted: SENT stays 0.
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/outbound-tick/run.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrapMetaGovernanceStorage, createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-outbound-tick-');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_OUTBOUND_DAILY;
delete process.env.SOLOMON_OUTBOUND_TICK_MS;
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

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ON = { SOLOMON_OUTBOUND_DAILY: '1' } as NodeJS.ProcessEnv;
const BUSINESS_TZ = 'America/Phoenix'; // configuration in the fixture; server code never names a place
const IDENTITY = { fromName: 'Robbie at Ronin', postalAddress: '100 N Central Ave, Phoenix, AZ 85004', unsubscribeLine: 'Reply "unsubscribe" and I will not email you again.' };
const MAILBOX = { mailboxId: 'm1', address: 'robbie@ronin.example', dailyCap: 25, minSpacingSec: 180, window: { startMinute: 9 * 60, endMinute: 17 * 60 } };
const SEGMENT = { segmentId: 'seg-hvac', campaignId: 'camp-1', target: 'HVAC contractors', area: 'Phoenix AZ' };
const CONFIG = { senderIdentity: IDENTITY, yourBusiness: 'Ronin, local marketing for home-service businesses', mailboxes: [MAILBOX], segments: [SEGMENT], bookingLink: null, timezone: BUSINESS_TZ };
const HEALTHY = { verifierConfigured: true, heldUnverified: 0, bounceRate: 0.01, breakerTripped: false, sendPausedUntil: null };
const RULES = [{ metric: 'bounceRate' as const, op: '>' as const, threshold: 0.03, minSample: 20 }];
const WRITE_TOOLS = /^(?:start_revenue_workflow|stop_revenue_workflow|approve_wholesale_batch|outreach_control|set_daemon|set_autopilot|run_autopilot|run_day|send_\w+|create_\w+|add_\w+)$/;

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON OUTBOUND DAILY TICK');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const { getDb } = await import('../../server/src/storage/db.js');
  const store = await import('../../server/src/runtime/outbound/store.js');
  const control = await import('../../server/src/runtime/outbound/control.js');
  const config = await import('../../server/src/runtime/outbound/config.js');
  const kill = await import('../../server/src/runtime/outbound/kill-rules.js');
  const batches = await import('../../server/src/runtime/outbound/outreach-batch.js');
  const planner = await import('../../server/src/runtime/outbound/mailbox-planner.js');
  const time = await import('../../server/src/runtime/outbound/local-time.js');
  const job = await import('../../server/src/runtime/outbound/daily-job.js');
  const registry = await import('../../server/src/runtime/control-plane/scheduled-job-handlers.js');
  const scheduler = await import('../../server/src/runtime/control-plane/scheduler.js');
  const tickMod = await import('../../server/src/runtime/outbound-daily-tick.js');
  const { RoninCrm, __setRoninCrmForTests } = await import('../../server/src/runtime/ronin-crm-mcp.js');
  const { LeadRecord } = await import('../../server/src/apps/leadengine/lead-record.js');
  type Deliverability = Awaited<ReturnType<typeof tickMod.defaultReadCrmDeliverability>>;

  config.__setDeviceTimezoneForTests(() => null);
  let nowMs = Date.parse('2026-10-06T12:00:00.000Z'); // 05:00 in the fixture zone
  store.__setOutboundClock(() => new Date(nowMs));

  const step = async (name: string, fn: () => Promise<string> | string): Promise<void> => {
    try { harness.check(name, true, await fn()); } catch (error) { harness.check(name, false, error instanceof Error ? error.message : String(error)); }
  };
  const jobsFor = (tenant: string) => scheduler.listScheduledJobs().filter((j) => j.tenantId === tenant && j.jobType === job.OUTBOUND_DAILY_JOB_TYPE);
  const count = (sql: string, ...args: string[]): number => Number((getDb().prepare(sql).get(...args) as { n: number }).n);
  const handlerRegistered = (): boolean => {
    try { registry.registerScheduledJobHandler(job.OUTBOUND_DAILY_JOB_TYPE, async () => {}); } catch (error) { return /HANDLER_ALREADY_REGISTERED/.test(String(error)); }
    registry.__clearScheduledJobHandlersForTests();
    return false;
  };

  // ── fakes: a CRM per behaviour (every call counted), a finder, a verifier ──
  const crmCalls: string[] = [];
  const fakeCrm = (mode: 'healthy' | 'throwing' | 'fallback') => new RoninCrm({
    async callTool(tool: string) {
      crmCalls.push(tool);
      if (mode === 'throwing') throw new Error('CRM unreachable');
      const ok = (data: unknown) => ({ ok: true, result: { structuredContent: data } });
      if (tool === 'revenue_readiness') return mode === 'healthy' ? ok({ workflow: { state: 'active' }, deliverability: HEALTHY }) : { ok: false, error: 'unknown tool revenue_readiness' };
      if (tool === 'revenue_workflow_status') return ok({ workflow: { state: 'stopped' }, approval_batch: { count: 0, manifest_hash: '', drafts: [] } });
      if (tool === 'situation_report') return ok({ contacts_by_status: [], pipeline: [] });
      if (tool === 'list_campaigns') return ok({ campaigns: [] });
      return { ok: false, error: `unknown tool ${tool}` };
    },
  } as never);
  /** The real reader (defaultReadCrmDeliverability) over the CRM this tenant is given; null = no CRM at all. */
  const crmFor: Record<string, ReturnType<typeof fakeCrm> | null> = {};
  const crmReads: string[] = [];
  let gate: Promise<void> | null = null;
  const readCrm = async (tenantId: string): Promise<Deliverability> => {
    crmReads.push(tenantId);
    if (gate && tenantId === 'tk07') await gate;
    __setRoninCrmForTests(tenantId in crmFor ? crmFor[tenantId]! : null);
    try { return await tickMod.defaultReadCrmDeliverability(tenantId); } finally { __setRoninCrmForTests(undefined); }
  };
  let leadNo = 0;
  const findLeads = async () => {
    leadNo += 1;
    const rec = new LeadRecord({ businessName: `Tick Lead ${leadNo} Heating`, osmId: `node/${9000 + leadNo}`, domain: `tick${leadNo}.example`, website: `https://tick${leadNo}.example`, city: 'Anytown', emails: [`owner@tick${leadNo}.example`], patternEmails: [] });
    rec.stamp('businessName', 'OpenStreetMap (Overpass)', `https://www.openstreetmap.org/node/${9000 + leadNo}`);
    return { leads: [rec], blocked: false, blockReason: '', acquisitionFailed: false, acquisitionFailureReason: '', coverageNotes: [] };
  };
  const verifyEmail = async () => ({ verdict: 'deliverable' as const, costMicros: 2500, source: 'fake-verifier' });
  const configured = (tenant: string, over: Record<string, unknown> = {}, arm = true): void => {
    config.setOutboundConfig(tenant, 'owner', { ...CONFIG, ...over });
    kill.declareSegmentTest({ tenantId: tenant, segmentId: 'seg-hvac', campaignId: 'camp-1', hypothesis: 'HVAC owners reply above 2%', testVolume: 100, rules: RULES, declaredBy: 'owner' });
    if (arm) control.armOutbound(tenant, 'owner', '');
  };

  try {
    await step('TK01 no SOLOMON_OUTBOUND_DAILY=1 → started:false, reason, no handler', async () => {
      registry.__clearScheduledJobHandlersForTests();
      for (const env of [{}, { SOLOMON_OUTBOUND_DAILY: '0' }, { SOLOMON_OUTBOUND_DAILY: 'true' }] as NodeJS.ProcessEnv[]) {
        const t = tickMod.startOutboundDailyTick({ env, autoStart: true });
        assert.equal(t.started, false);
        assert.equal(t.reason, 'SOLOMON_OUTBOUND_DAILY is not 1');
        assert.deepEqual(await t.tick(), { skipped: 'OFF', scheduled: [], reclaimed: [], handled: [], failed: [] });
        t.stop();
      }
      assert.equal(handlerRegistered(), false, 'no outbound handler was registered');
      return 'unset / 0 / true → off, no handler';
    });

    await step('TK02 SOLOMON_OUTBOUND_DAILY=1 + autoStart:false registers once; a second start does not throw', () => {
      registry.__clearScheduledJobHandlersForTests();
      const a = tickMod.startOutboundDailyTick({ env: ON, autoStart: false, deps: { readCrmDeliverability: readCrm, findLeads, verifyEmail } });
      const b = tickMod.startOutboundDailyTick({ env: ON, autoStart: false, deps: { readCrmDeliverability: readCrm, findLeads, verifyEmail } });
      assert.equal(a.started, true);
      assert.equal(b.started, true);
      assert.equal(handlerRegistered(), true, 'the outbound handler is registered');
      a.stop(); b.stop();
      return 'registered once; second start ok';
    });

    // One registration for the rest of the suite (the first start's deps win, as in production).
    registry.__clearScheduledJobHandlersForTests();
    tickMod.__resetOutboundTickForTests();
    const tick = tickMod.startOutboundDailyTick({ env: ON, autoStart: false, deps: { readCrmDeliverability: readCrm, findLeads, verifyEmail } });

    await step('TK03 ARMED + complete config → exactly 1 job at the next 05:45 local; re-tick adds none; STOPPED / incomplete / unconfigured → 0', async () => {
      configured('tk03');
      configured('tk03s', {}, false); // configured, never armed (STOPPED)
      config.setOutboundConfig('tk03i', 'owner', { yourBusiness: 'Ronin' }); // incomplete
      control.armOutbound('tk03i', 'owner', ''); // armed directly, bypassing the route's config check
      control.armOutbound('tk03u', 'owner', ''); // armed, never configured
      for (const t of ['tk05a', 'tk05b', 'tk05c', 'tk04h', 'tk06', 'tk07']) configured(t);
      crmFor.tk05b = fakeCrm('throwing');
      crmFor.tk05c = fakeCrm('fallback');
      crmFor.tk04h = fakeCrm('healthy');
      crmFor.tk07 = fakeCrm('healthy');
      const first = await tick.tick('2026-10-06T12:00:00.000Z');
      const again = await tick.tick('2026-10-06T12:10:00.000Z');
      assert.equal(first.skipped, null);
      assert.ok(first.scheduled.includes('tk03'));
      assert.deepEqual(again.scheduled, []);
      const jobs = jobsFor('tk03');
      assert.equal(jobs.length, 1);
      assert.deepEqual([jobs[0]!.status, jobs[0]!.runAt, jobs[0]!.nextRunAt, jobs[0]!.timezone, jobs[0]!.scheduleKey], ['SCHEDULED', '2026-10-06T12:45:00.000Z', '2026-10-06T12:45:00.000Z', BUSINESS_TZ, 'outbound.daily-stage']);
      for (const t of ['tk03s', 'tk03i', 'tk03u']) assert.equal(jobsFor(t).length, 0, `${t} gets no job`);
      assert.equal(crmReads.length, 0, 'scheduling reads no CRM');
      return `tk03 → 1 job at ${jobs[0]!.runAt} (${jobs[0]!.timezone}) · re-tick 0 new · STOPPED/incomplete/unconfigured 0`;
    });

    // The owner stops tk06 after its job was scheduled.
    control.stopOutbound('tk06', 'owner', 'route: pill');
    nowMs = Date.parse('2026-10-06T12:45:00.000Z');
    const at0545 = await tick.tick('2026-10-06T12:45:00.000Z');

    await step('TK04 at 05:45: healthy readout + finder + verifier → a STAGED batch; the job moves to the next day\'s 05:45', () => {
      const b = batches.getLiveBatch('tk04h', '2026-10-06');
      assert.ok(b, 'a batch was staged');
      assert.equal(b!.status, 'STAGED');
      assert.equal(b!.items.length, 1);
      assert.equal(b!.timezone, BUSINESS_TZ);
      assert.equal(b!.expiresAt, '2026-10-07T06:59:59.999Z', 'the batch expires at the end of the local day');
      assert.equal(b!.items[0]!.plannedAt, '2026-10-06T16:00:00.000Z', '09:00 local');
      assert.equal(control.getOutboundControl('tk04h').state, 'ARMED');
      const j = jobsFor('tk04h')[0]!;
      assert.deepEqual([j.status, j.runAt], ['SCHEDULED', '2026-10-07T12:45:00.000Z']);
      assert.ok(at0545.handled.includes(j.id));
      assert.equal(count("SELECT COUNT(*) AS n FROM ob_events WHERE tenant_id = 'tk04h' AND kind = 'APPROVED'"), 0, 'staged, never approved');
      return `STAGED ${b!.items.length} item, expires ${b!.expiresAt}, next run ${j.runAt}`;
    });

    await step('TK05 the real reader: no CRM / throwing / fallback readiness → null → TRIPPED "cannot see deliverability"; healthy → its readout', async () => {
      for (const t of ['tk05a', 'tk05b', 'tk05c']) {
        const c = control.getOutboundControl(t);
        assert.equal(c.state, 'TRIPPED', `${t} tripped`);
        assert.match(c.reason, /cannot see deliverability/);
        assert.equal(batches.getLiveBatch(t, '2026-10-06'), null, `${t} staged nothing`);
      }
      assert.ok(crmCalls.includes('revenue_readiness') && crmCalls.includes('situation_report'), 'the fallback path was read');
      __setRoninCrmForTests(null);
      assert.equal(await tickMod.defaultReadCrmDeliverability('x'), null);
      __setRoninCrmForTests(fakeCrm('throwing'));
      assert.equal(await tickMod.defaultReadCrmDeliverability('x'), null);
      __setRoninCrmForTests(fakeCrm('fallback'));
      assert.equal(await tickMod.defaultReadCrmDeliverability('x'), null);
      __setRoninCrmForTests(fakeCrm('healthy'));
      assert.deepEqual(await tickMod.defaultReadCrmDeliverability('x'), HEALTHY);
      __setRoninCrmForTests(undefined);
      return `tk05a/b/c TRIPPED: "${control.getOutboundControl('tk05a').reason}"`;
    });

    await step('TK06 a STOPPED tenant with a due job: not tripped, its CRM not read', () => {
      const c = control.getOutboundControl('tk06');
      assert.equal(c.state, 'STOPPED');
      assert.equal(c.reason, 'route: pill');
      assert.ok(!crmReads.includes('tk06'), 'the CRM was never read for tk06');
      assert.ok(crmReads.includes('tk04h') && crmReads.includes('tk05a'), 'armed tenants were read');
      const j = jobsFor('tk06')[0]!;
      assert.ok(at0545.handled.includes(j.id), 'the job ran and skipped');
      assert.equal(j.runAt, '2026-10-07T12:45:00.000Z');
      return `tk06 ${c.state} ("${c.reason}") · CRM reads: ${[...new Set(crmReads)].join(', ')}`;
    });

    await step('TK07 a tick during a running cycle is skipped', async () => {
      let release!: () => void;
      gate = new Promise<void>((r) => { release = r; });
      nowMs = Date.parse('2026-10-07T12:45:00.000Z');
      const running = tick.tick('2026-10-07T12:45:00.000Z');
      await new Promise((r) => setTimeout(r, 30));
      const second = await tick.tick('2026-10-07T12:46:00.000Z');
      assert.equal(second.skipped, 'CYCLE_RUNNING');
      release();
      const done = await running;
      gate = null;
      assert.equal(done.skipped, null);
      assert.ok(done.handled.includes(jobsFor('tk07')[0]!.id));
      return `second tick → ${second.skipped}; first finished (${done.handled.length} handled)`;
    });

    await step('TK08 the tick is outside runtime/outbound/ and index.ts starts it only via startOutboundDailyTick', () => {
      const tickPath = join(root, 'server', 'src', 'runtime', 'outbound-daily-tick.ts');
      assert.equal(dirname(tickPath), join(root, 'server', 'src', 'runtime'), 'not under runtime/outbound/');
      assert.ok(readFileSync(tickPath, 'utf8').includes('export function startOutboundDailyTick('));
      const index = readFileSync(join(root, 'server', 'src', 'index.ts'), 'utf8');
      const refs = index.split('\n').filter((l) => !/^\s*\/\//.test(l) && /outbound-daily-tick|startOutboundDailyTick|SOLOMON_OUTBOUND_DAILY/.test(l));
      assert.equal(refs.length, 1, refs.join('\n'));
      assert.match(refs[0]!, /void import\('\.\/runtime\/outbound-daily-tick\.js'\)\.then\(\(m\) => m\.startOutboundDailyTick\(\)\)\.catch\(/);
      const listen = index.indexOf('app.listen(');
      assert.ok(listen > 0 && index.indexOf("import('./runtime/outbound-daily-tick.js')") > listen, 'started in the listen callback');
      return 'one lazy start, inside the listen callback';
    });

    await step('TK09 DST (America/New_York): days end at the right instant and 05:45 is 05:45 on both sides of March and November', () => {
      const NY = 'America/New_York';
      assert.equal(time.startOfLocalDay('2026-03-08', NY), '2026-03-08T05:00:00.000Z');
      assert.equal(time.endOfLocalDay('2026-03-08', NY), '2026-03-09T03:59:59.999Z', 'spring forward: a 23 h day');
      assert.equal(time.startOfLocalDay('2026-11-01', NY), '2026-11-01T04:00:00.000Z');
      assert.equal(time.endOfLocalDay('2026-11-01', NY), '2026-11-02T04:59:59.999Z', 'fall back: a 25 h day');
      assert.equal(job.nextOutboundDailyRunAt('2026-03-07T12:00:00.000Z', NY), '2026-03-08T09:45:00.000Z', 'Mar 8 05:45 EDT (after the jump)');
      assert.equal(job.nextOutboundDailyRunAt('2026-03-07T06:00:00.000Z', NY), '2026-03-07T10:45:00.000Z', 'Mar 7 05:45 EST');
      assert.equal(job.nextOutboundDailyRunAt('2026-10-31T12:00:00.000Z', NY), '2026-11-01T10:45:00.000Z', 'Nov 1 05:45 EST (after the fall back)');
      assert.equal(job.nextOutboundDailyRunAt('2026-10-30T12:00:00.000Z', NY), '2026-10-31T09:45:00.000Z', 'Oct 31 05:45 EDT');
      assert.equal(time.localDateOf('2026-03-08T04:59:59.000Z', NY), '2026-03-07');
      assert.equal(time.localDateOf('2026-03-08T05:00:00.000Z', NY), '2026-03-08');
      const before = planner.planSendSchedule({ items: [{ itemId: 'a' }], mailboxes: [MAILBOX], sentHistory: [], now: '2026-03-06T08:00:00.000Z', timeZone: NY });
      const after = planner.planSendSchedule({ items: [{ itemId: 'a' }], mailboxes: [MAILBOX], sentHistory: [], now: '2026-03-09T08:00:00.000Z', timeZone: NY });
      assert.equal(before.slots[0]!.plannedAt, '2026-03-06T14:00:00.000Z', '09:00 EST');
      assert.equal(after.slots[0]!.plannedAt, '2026-03-09T13:00:00.000Z', '09:00 EDT');
      const frozen = batches.freezeOutreachBatch({ tenantId: 'tk09', preparedFor: '2026-11-01', timezone: NY, items: [], screenedOut: [], senderIdentity: IDENTITY, totals: { leadEngineRunId: null, verifierChecks: 0, verifierCostMicros: 0, modelCalls: 0, expected: null, leadEngineRuns: 0 } });
      assert.equal(frozen.expiresAt, '2026-11-02T04:59:59.999Z');
      return 'Mar 8 23 h, Nov 1 25 h · 05:45 → 10:45Z/09:45Z/10:45Z · window 14:00Z → 13:00Z · expiry follows';
    });

    await step('TK10 non-US zones: Asia/Kolkata (+05:30) and Europe/London (BST → GMT) are local; a Kolkata tenant\'s batch is a Kolkata day', async () => {
      const IN = 'Asia/Kolkata';
      const UK = 'Europe/London';
      assert.equal(job.nextOutboundDailyRunAt('2026-10-06T00:00:00.000Z', IN), '2026-10-06T00:15:00.000Z', '05:45 IST');
      assert.equal(time.endOfLocalDay('2026-10-06', IN), '2026-10-06T18:29:59.999Z');
      assert.equal(time.startOfLocalDay('2026-10-25', UK), '2026-10-24T23:00:00.000Z');
      assert.equal(time.endOfLocalDay('2026-10-25', UK), '2026-10-25T23:59:59.999Z', 'BST → GMT: a 25 h day');
      assert.equal(job.nextOutboundDailyRunAt('2026-10-24T12:00:00.000Z', UK), '2026-10-25T05:45:00.000Z', '05:45 GMT');
      configured('tk10', { timezone: IN });
      crmFor.tk10 = fakeCrm('healthy');
      nowMs = Date.parse('2026-10-08T00:00:00.000Z'); // 05:30 on 8 Oct in Kolkata
      await tick.tick('2026-10-08T00:00:00.000Z');
      const j = jobsFor('tk10')[0]!;
      assert.deepEqual([j.runAt, j.timezone], ['2026-10-08T00:15:00.000Z', IN]);
      nowMs = Date.parse('2026-10-08T00:15:00.000Z');
      await tick.tick('2026-10-08T00:15:00.000Z');
      const b = batches.getLiveBatch('tk10', '2026-10-08');
      assert.ok(b, 'staged for the Kolkata date (still 7 Oct in UTC)');
      assert.equal(b!.expiresAt, '2026-10-08T18:29:59.999Z');
      assert.equal(b!.items[0]!.plannedAt, '2026-10-08T03:30:00.000Z', '09:00 IST');
      assert.equal(jobsFor('tk10')[0]!.runAt, '2026-10-09T00:15:00.000Z');
      return `05:45 IST = ${j.runAt} · batch for 2026-10-08 expires ${b!.expiresAt} · London 25 h day`;
    });

    await step('TK11 no resolvable zone: timezone missing, nothing scheduled, a due job fails OUTBOUND_NOT_CONFIGURED without reading the CRM; only a named zone counts on a UTC device', async () => {
      const { timezone: _zone, ...noZone } = CONFIG;
      config.setOutboundConfig('tk11', 'owner', noZone);
      assert.deepEqual(config.getOutboundConfig('tk11').missing, ['timezone']);
      assert.equal(config.getOutboundConfig('tk11').timezone, null);
      control.armOutbound('tk11', 'owner', ''); // armed directly (the route would refuse: OR13)
      nowMs = Date.parse('2026-10-08T10:00:00.000Z');
      const r = await tick.tick('2026-10-08T10:00:00.000Z');
      assert.ok(!r.scheduled.includes('tk11'));
      assert.equal(jobsFor('tk11').length, 0);
      // A job that exists anyway (scheduled before the zone went away) fails closed.
      const stale = scheduler.scheduleDeterministicJob({ tenantId: 'tk11', jobType: job.OUTBOUND_DAILY_JOB_TYPE, scheduleKey: 'tk11-stale', timezone: 'UTC', runAt: '2026-10-08T10:00:00.000Z', dedupeKey: 'tk11-stale', payload: {} });
      const reads = crmReads.length;
      const ran = await tick.tick('2026-10-08T10:01:00.000Z');
      assert.ok(ran.failed.some((f) => f.jobId === stale.id && /OUTBOUND_NOT_CONFIGURED/.test(f.error)), JSON.stringify(ran.failed));
      assert.equal(crmReads.length, reads, 'no CRM read');
      assert.equal(control.getOutboundControl('tk11').state, 'ARMED', 'not tripped');
      // The device default: only a zone the device actually names. A UTC box names none unless the owner says so.
      assert.equal(config.resolveDeviceBusinessTimezone({ SOLOMON_TIMEZONE: 'Europe/Berlin' } as NodeJS.ProcessEnv), 'Europe/Berlin');
      assert.equal(config.resolveDeviceBusinessTimezone({ SOLOMON_TIMEZONE: 'UTC' } as NodeJS.ProcessEnv), 'UTC', 'UTC named explicitly counts');
      config.__setDeviceTimezoneForTests(() => 'Europe/Berlin');
      try {
        assert.deepEqual(config.getOutboundConfig('tk11').missing, [], 'the device zone is the default');
        assert.equal(config.getOutboundConfig('tk11').timezone, 'Europe/Berlin');
      } finally { config.__setDeviceTimezoneForTests(() => null); }
      return `missing ["timezone"] · 0 scheduled · stale job → OUTBOUND_NOT_CONFIGURED, CRM unread, ${control.getOutboundControl('tk11').state}`;
    });

    await step('TK12 a run that died mid-way: stuck after 2 h, reclaimed to the next 05:45 and audited, shown to the owner, cleared once that run happened', async () => {
      const { buildOutboundSnapshot } = await import('../../server/src/runtime/outbound/snapshot.js');
      const iso = (t: string) => new Date(Date.parse(t)).toISOString();
      configured('tk12');
      crmFor.tk12 = fakeCrm('healthy');
      nowMs = Date.parse('2026-10-08T10:00:00.000Z');
      await tick.tick(iso('2026-10-08T10:00:00.000Z'));
      const j = jobsFor('tk12')[0]!;
      assert.equal(j.runAt, '2026-10-08T12:45:00.000Z');
      // The process dies during the 05:45 run: the job is leased and never completed.
      const leasedAt = '2026-10-08T12:46:00.000Z';
      getDb().prepare("UPDATE meta_scheduled_jobs SET status = 'LEASED', leaseOwner = ?, updatedAt = ? WHERE id = ?").run(`${j.id}:${leasedAt}`, leasedAt, j.id);
      nowMs = Date.parse('2026-10-08T13:46:00.000Z');
      assert.equal(buildOutboundSnapshot('tk12').stuck, null, 'one hour leased is not stuck yet');
      const early = await tick.tick(iso('2026-10-08T13:46:00.000Z'));
      assert.deepEqual(early.reclaimed, []);
      nowMs = Date.parse('2026-10-08T14:47:00.000Z');
      assert.deepEqual(buildOutboundSnapshot('tk12').stuck, { jobId: j.id, since: leasedAt, reclaimedAt: null }, 'stuck shows before the tick reclaims it');
      const late = await tick.tick(iso('2026-10-08T14:47:00.000Z'));
      assert.deepEqual(late.reclaimed, [j.id]);
      const after = jobsFor('tk12')[0]!;
      assert.deepEqual([after.status, after.runAt], ['SCHEDULED', '2026-10-09T12:45:00.000Z']);
      const rows = (getDb().prepare('SELECT requestPayload FROM ledger WHERE tenantId = ? ORDER BY rowid ASC').all('tk12') as Array<{ requestPayload: string }>)
        .map((r) => JSON.parse(r.requestPayload) as Record<string, unknown>).filter((r) => r.kind === 'outbound.daily-job.reclaimed');
      assert.equal(rows.length, 1);
      assert.deepEqual([rows[0]!.jobId, rows[0]!.leasedAt, rows[0]!.nextRunAt], [j.id, leasedAt, '2026-10-09T12:45:00.000Z']);
      assert.deepEqual(buildOutboundSnapshot('tk12').stuck, { jobId: j.id, since: leasedAt, reclaimedAt: '2026-10-08T14:47:00.000Z' }, 'lost and rescheduled shows until that run');
      nowMs = Date.parse('2026-10-09T12:45:00.000Z');
      const ran = await tick.tick(iso('2026-10-09T12:45:00.000Z'));
      assert.ok(ran.handled.includes(j.id), 'the rescheduled 05:45 ran');
      assert.equal(jobsFor('tk12')[0]!.runAt, '2026-10-10T12:45:00.000Z');
      assert.equal(buildOutboundSnapshot('tk12').stuck, null, 'cleared once the rescheduled run happened');
      assert.ok(batches.getLiveBatch('tk12', '2026-10-09'), 'and it staged the day\'s batch');
      return `LEASED 1 h → no notice · 2 h → stuck · tick reclaimed → next ${after.runAt} (1 ledger row) · ran → cleared, batch staged`;
    });

    await step('TKZZ hermetic: fetch 0, non-loopback sockets 0, CRM writes 0, SENT 0', () => {
      tick.stop();
      assert.equal(networkCalls, 0);
      assert.deepEqual(externalSockets, []);
      assert.deepEqual(crmCalls.filter((t) => WRITE_TOOLS.test(t)), []);
      assert.equal(count("SELECT COUNT(*) AS n FROM ob_events WHERE kind = 'SENT'"), 0);
      return `fetch ${networkCalls} · sockets ${externalSockets.length} · CRM calls ${crmCalls.length} (reads only) · SENT 0`;
    });
  } finally {
    __setRoninCrmForTests(undefined);
  }
  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
