#!/usr/bin/env tsx
/**
 * OUTBOUND ROUTES (remake belt "autonomous except the send", slice 2, slice2-plan.md §3 / §6)
 *
 *   OR01  a fresh tenant's snapshot: outbound-v1, STOPPED, no batch, configured:false
 *   OR02  SSE: the first frame is `event: outbound` + the snapshot; a stop after arm pushes STOPPED; view=board
 *         holds board presence exactly while the stream is open
 *   OR03  config: http booking link / cap 500 / CRLF fromName → 400 CONFIG_INVALID naming the field; valid
 *         changes are versions 1 then 2 with one outbound.config.set row each; the source never rewrites a row
 *   OR04  arm: incomplete config → 409 OUTBOUND_NOT_CONFIGURED; complete → ARMED; from TRIPPED the readback decides
 *   OR05  tests: 201, repeat 409 DECLARATION_IMMUTABLE, volume 0 → 400, unknown segment → 409 SEGMENT_NOT_CONFIGURED
 *   OR06  approve: wrong hash → 409 and 0 APPROVED; right hash → transmitted:false, N APPROVED, 0 SENT
 *   OR07  drop: a new id and hash, the old batch SUPERSEDED, the old hash → 409 BATCH_NOT_STAGED; a stale drop hash → 409
 *   OR08  another tenant → 403; a CUSTOMER behind requireRoles(['ROOT']) → 403
 *   OR09  the guard covers the mutations but not /stop; index.ts mounts the router after the guard, ROOT only
 *   OR10  stand down stops an ARMED outbound; arming device control never re-arms it; TRIPPED stays TRIPPED
 *   OR11  R04 still holds for runtime/outbound/* (and the slice-2 voice/route files), through the whole static import
 *         closure: no transport, CRM module, send gate or socket module anywhere in it, and no fetch( in the files
 *   OR12  mapOutboundError: every §3.3 code → its status; FAIL_CLOSED-wrapped codes still map
 *   OR14  slice 3: POST /events/skip is guarded (not exempt) and ROOT only; nothing held → 409 NOTHING_HELD; any other
 *         id → 409 EVENT_NOT_HELD and nothing moves; the held id → a ledger DECISION naming the event and the owner,
 *         the cursor moves past exactly that event and the snapshot's heldEvent clears; a held row with no seq → 409
 *
 * Hermetic: SQLite under a temp dir, a pinned outbound clock, an in-process express app on loopback driven with
 * node:http (fetch is a spy that must stay at 0), a fake CRM whose every call is counted (0), and a socket spy
 * that records any connection that is not loopback (0). Nothing is transmitted.
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/outbound-routes/run.ts
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrapMetaGovernanceStorage, createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-outbound-routes-');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_DESKTOP_CONTROL_NONCE;
delete process.env.SOLOMON_CS_LOCAL_GUARD;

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
const T0 = Date.parse('2026-10-06T14:00:00.000Z'); // Tue 6 Oct 2026, 07:00 in Phoenix
const TODAY = '2026-10-06';
const IDENTITY = { fromName: 'Robbie at Ronin', postalAddress: '100 N Central Ave, Phoenix, AZ 85004', unsubscribeLine: 'Reply "unsubscribe" and I will not email you again.' };
const MAILBOX = { mailboxId: 'm1', address: 'robbie@ronin.example', dailyCap: 25, minSpacingSec: 180, window: { startMinute: 9 * 60, endMinute: 17 * 60 } };
// The business zone is configuration (tests only; server code never names a place). The device has none here.
const BUSINESS_TZ = 'America/Phoenix';
const SEGMENT = { segmentId: 'seg-hvac', campaignId: 'camp-1', target: 'HVAC contractors', area: 'Phoenix AZ' };
const FULL_CONFIG = { senderIdentity: IDENTITY, yourBusiness: 'Ronin, local marketing for home-service businesses', mailboxes: [MAILBOX], segments: [SEGMENT], bookingLink: 'https://cal.ronin.example/robbie', timezone: BUSINESS_TZ };
const RULES = [{ metric: 'bounceRate', op: '>', threshold: 0.03, minSample: 20 }, { metric: 'positiveReplyRate', op: '<', threshold: 0.02, minSample: 40 }];

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON OUTBOUND ROUTES');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { getDb } = await import('../../server/src/storage/db.js');
  const store = await import('../../server/src/runtime/outbound/store.js');
  const control = await import('../../server/src/runtime/outbound/control.js');
  const batches = await import('../../server/src/runtime/outbound/outreach-batch.js');
  const presence = await import('../../server/src/runtime/outbound/board-presence.js');
  const snapshot = await import('../../server/src/runtime/outbound/snapshot.js');
  const { outboundRouter, mapOutboundError } = await import('../../server/src/routes/outbound.js');
  const { OutboundConfigError, __setDeviceTimezoneForTests } = await import('../../server/src/runtime/outbound/config.js');
  // A device that names no zone (a UTC headless box): nothing may fall back to any zone.
  __setDeviceTimezoneForTests(() => null);
  const { requireRoles } = await import('../../server/src/runtime/account-auth.js');
  const { isGuardedMutation } = await import('../../server/src/runtime/control-surface/authority/local-guard.js');
  const { RoninCrm, __setRoninCrmForTests } = await import('../../server/src/runtime/ronin-crm-mcp.js');
  for (const id of ['or01', 'or02', 'or03', 'or04', 'or05', 'or06', 'or07', 'or10', 'or10b', 'or13', 'or14']) { try { createTenant(id, `Outbound routes ${id}`); } catch { /* exists */ } }

  // Any CRM call at all (read or write) is counted: these routes must never reach the CRM.
  let crmCalls = 0;
  __setRoninCrmForTests(new RoninCrm({ async callTool() { crmCalls += 1; return { ok: false, error: 'CRM_FORBIDDEN_IN_THIS_SUITE' }; } } as never));

  let nowMs = T0;
  store.__setOutboundClock(() => new Date(nowMs));

  const step = async (name: string, fn: () => Promise<string> | string): Promise<void> => {
    try { harness.check(name, true, await fn()); } catch (error) { harness.check(name, false, error instanceof Error ? error.message : String(error)); }
  };
  const count = (sql: string, ...args: string[]): number => Number((getDb().prepare(sql).get(...args) as { n: number }).n);
  const events = (tenant: string, kind: string): number => count('SELECT COUNT(*) AS n FROM ob_events WHERE tenant_id = ? AND kind = ?', tenant, kind);
  const ledgerKinds = (tenant: string, kind: string): number => (getDb().prepare('SELECT requestPayload FROM ledger WHERE tenantId = ?').all(tenant) as Array<{ requestPayload: string }>)
    .filter((r) => (JSON.parse(r.requestPayload) as { kind?: string }).kind === kind).length;

  // ── the app: a fake ROOT session bound to the tenant named by x-test-tenant (default or01) ──
  const require = createRequire(join(root, 'server', 'package.json'));
  const express = require('express');
  const app = express();
  app.use((req: http.IncomingMessage & { header(n: string): string | undefined }, res: { locals: Record<string, unknown> }, next: () => void) => {
    const tenant = req.header('x-test-tenant') ?? 'or01';
    const role = req.header('x-test-role') ?? 'ROOT';
    res.locals.authSession = { account: { id: 'owner-robbie', defaultTenantId: tenant, role }, sessionToken: 't', expiresAt: '2099-01-01T00:00:00Z' };
    next();
  });
  app.use('/api/outbound', requireRoles(['ROOT']), express.json({ limit: '64kb' }), outboundRouter);
  const server: http.Server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as net.AddressInfo).port;

  type Reply = { status: number; json: { ok: boolean; error?: string; field?: string; data?: any; message?: string } };
  const call = (method: string, path: string, o: { tenant?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<Reply> => new Promise((resolveCall, reject) => {
    const payload = o.body === undefined ? undefined : JSON.stringify(o.body);
    const req = http.request({ host: '127.0.0.1', port, method, path: `/api/outbound${path}`, headers: { 'x-test-tenant': o.tenant ?? 'or01', ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}), ...(o.headers ?? {}) } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => { try { resolveCall({ status: res.statusCode ?? 0, json: JSON.parse(text) }); } catch (error) { reject(new Error(`bad JSON ${res.statusCode}: ${text.slice(0, 200)}`)); } });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
  /** An SSE reader: frames in arrival order, next(predicate) waits for a matching one, close() hangs up. */
  const openStream = (path: string, tenant: string): Promise<{ next(match?: (f: string) => boolean, ms?: number): Promise<string>; close(): void }> => new Promise((resolveOpen, reject) => {
    const frames: string[] = [];
    let buffer = '';
    let wake: (() => void) | null = null;
    const req = http.get({ host: '127.0.0.1', port, path: `/api/outbound${path}`, headers: { 'x-test-tenant': tenant, accept: 'text/event-stream' } }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        buffer += chunk;
        for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (frame.startsWith('event:')) frames.push(frame);
        }
        wake?.();
      });
      resolveOpen({
        async next(match = () => true, ms = 3000) {
          const deadline = Date.now() + ms;
          for (;;) {
            const i = frames.findIndex(match);
            if (i >= 0) return frames.splice(0, i + 1)[i]!;
            if (Date.now() > deadline) throw new Error(`no matching SSE frame within ${ms} ms`);
            await new Promise<void>((r) => { wake = r; setTimeout(r, 50); });
          }
        },
        close() { req.destroy(); },
      });
    });
    req.on('error', (error) => { if (!/aborted|socket hang up/i.test(error.message)) reject(error); });
  });
  const settle = (ms = 80): Promise<void> => new Promise((r) => setTimeout(r, ms));
  const frameData = (frame: string) => JSON.parse(frame.slice(frame.indexOf('data: ') + 6)) as { control: { state: string } };

  // ── fixtures: a frozen, staged batch of n first touches for TODAY ──
  const item = (tenant: string, n: number) => ({
    itemId: `obt_${tenant}_${n}`, kind: 'FIRST_TOUCH' as const, segmentId: 'seg-hvac', campaignId: 'camp-1', contactKey: `domain:l${n}.example`,
    to: `owner@l${n}.example`, mailboxId: 'm1', plannedAt: new Date(Date.parse('2026-10-06T16:00:00.000Z') + n * 180_000).toISOString(),
    subject: `A question for Lead ${n} Heating`, body: `Hi Lead ${n} team,\n\nWould a short call next week be useful?`, inReplyToTouchId: null,
    evidence: [`businessName from OpenStreetMap https://www.openstreetmap.org/node/${n}`], receipt: { leadEngineRunId: `outbound-${TODAY}-seg-hvac`, verifierChecks: 1, verifierCostMicros: 2500, modelCalls: 0, expected: null },
  });
  const stage = (tenant: string, n: number) => batches.stageOutreachBatch(batches.freezeOutreachBatch({
    tenantId: tenant, preparedFor: TODAY, timezone: BUSINESS_TZ, items: Array.from({ length: n }, (_, i) => item(tenant, i + 1)),
    screenedOut: [{ contactKey: 'domain:bravo.example', address: 'info@bravo.example', reason: 'PATTERN_UNVERIFIED' }],
    senderIdentity: IDENTITY, totals: { leadEngineRunId: `outbound-${TODAY}-seg-hvac`, verifierChecks: n, verifierCostMicros: 2500 * n, modelCalls: 0, expected: null, leadEngineRuns: 1 },
  }));
  const configureAndArm = async (tenant: string): Promise<void> => {
    assert.equal((await call('PATCH', '/config', { tenant, body: FULL_CONFIG })).status, 200);
    assert.equal((await call('POST', '/arm', { tenant, body: { readback: '' } })).status, 200);
  };

  try {
    await step('OR01 a fresh tenant: outbound-v1, STOPPED, batch null, configured:false (and GET never trips)', async () => {
      const r = await call('GET', '/snapshot', { tenant: 'or01' });
      assert.equal(r.status, 200);
      const s = r.json.data;
      assert.equal(s.schema, 'outbound-v1');
      assert.equal(s.control.state, 'STOPPED');
      assert.equal(s.batch, null);
      assert.equal(s.configured, false);
      assert.deepEqual(s.config.missing, ['senderIdentity.fromName', 'senderIdentity.postalAddress', 'senderIdentity.unsubscribeLine', 'yourBusiness', 'mailboxes', 'segments', 'timezone']);
      assert.equal(s.preparedFor, '', 'no business zone known → no "today" is invented');
      assert.equal(s.timezone, null);
      assert.equal(s.stuck, null);
      assert.equal(ledgerKinds('or01', 'outbound.trip'), 0);
      return `${s.schema} · ${s.control.state} · batch ${s.batch} · configured ${s.configured}`;
    });

    await step('OR02 SSE: first frame is the snapshot; a stop after arm pushes STOPPED; view=board holds presence while open', async () => {
      const stream = await openStream('/events?view=board', 'or02');
      const first = await stream.next();
      assert.match(first, /^event: outbound\ndata: \{"schema":"outbound-v1"/);
      await settle();
      assert.equal(presence.isBoardOpen('or02'), true, 'board presence while the view=board stream is open');
      await configureAndArm('or02');
      await stream.next((f) => frameData(f).control.state === 'ARMED');
      const stopped = await call('POST', '/stop', { tenant: 'or02', body: { reason: 'pill' } });
      assert.equal(stopped.status, 200);
      const pushed = await stream.next((f) => frameData(f).control.state === 'STOPPED');
      assert.equal(frameData(pushed).control.state, 'STOPPED');
      stream.close();
      await settle(150);
      assert.equal(presence.isBoardOpen('or02'), false, 'closing the stream releases the board');
      const plain = await openStream('/events', 'or02');
      await plain.next();
      await settle();
      assert.equal(presence.isBoardOpen('or02'), false, 'a stream without view=board (the pill) is not a board');
      plain.close();
      return `first frame ok · STOPPED pushed (reason "${stopped.json.data.control.reason}") · board open → closed`;
    });

    await step('OR03 config: bad link / cap 500 / CRLF name → 400 with the field; valid → v1, v2 with one ledger row each; append-only source', async () => {
      const bad = async (body: unknown) => { const r = await call('PATCH', '/config', { tenant: 'or03', body }); return `${r.status}:${r.json.error}:${r.json.field}`; };
      assert.equal(await bad({ bookingLink: 'http://cal.ronin.example/robbie' }), '400:CONFIG_INVALID:bookingLink');
      assert.equal(await bad({ mailboxes: [{ ...MAILBOX, dailyCap: 500 }] }), '400:CONFIG_INVALID:mailboxes[0].dailyCap');
      assert.equal(await bad({ senderIdentity: { fromName: 'Robbie\r\nBcc: everyone@example.com' } }), '400:CONFIG_INVALID:senderIdentity.fromName');
      assert.equal(await bad({ mailboxes: [{ ...MAILBOX, minSpacingSec: 10 }] }), '400:CONFIG_INVALID:mailboxes[0].minSpacingSec');
      assert.equal(await bad({ segments: [{ ...SEGMENT, segmentId: 'Bad Id!' }] }), '400:CONFIG_INVALID:segments[0].segmentId');
      assert.equal(await bad({ sendNow: true }), '400:CONFIG_INVALID:sendNow');
      assert.equal(await bad({ timezone: 'Mars/Olympus_Mons' }), '400:CONFIG_INVALID:timezone');
      assert.equal(await bad({ timezone: '-07:00' }), '400:CONFIG_INVALID:timezone');
      assert.equal(await bad({ mailboxes: [{ ...MAILBOX, utcOffsetMinutes: -420 }] }), '400:CONFIG_INVALID:mailboxes[0].utcOffsetMinutes');
      const v1 = await call('PATCH', '/config', { tenant: 'or03', body: { senderIdentity: { fromName: 'Robbie at Ronin' }, yourBusiness: FULL_CONFIG.yourBusiness } });
      assert.equal(v1.status, 200);
      assert.equal(v1.json.data.version, 1);
      assert.ok(v1.json.data.missing.includes('mailboxes') && v1.json.data.missing.includes('senderIdentity.postalAddress'));
      const v2 = await call('PATCH', '/config', { tenant: 'or03', body: { senderIdentity: { postalAddress: IDENTITY.postalAddress, unsubscribeLine: IDENTITY.unsubscribeLine }, mailboxes: [MAILBOX], segments: [SEGMENT], timezone: BUSINESS_TZ, expectedVersion: 1 } });
      assert.equal(v2.status, 200);
      assert.equal(v2.json.data.version, 2);
      assert.deepEqual(v2.json.data.missing, []);
      assert.equal(v2.json.data.config.senderIdentity.fromName, 'Robbie at Ronin', 'identity merges field by field');
      const stale = await call('PATCH', '/config', { tenant: 'or03', body: { yourBusiness: 'x', expectedVersion: 1 } });
      assert.equal(`${stale.status}:${stale.json.error}`, '409:CONFIG_CONFLICT');
      assert.equal(ledgerKinds('or03', 'outbound.config.set'), 2);
      assert.equal(count("SELECT COUNT(*) AS n FROM ob_config WHERE tenant_id = 'or03'"), 2);
      const got = await call('GET', '/config', { tenant: 'or03' });
      assert.equal(got.json.data.version, 2);
      const ledgerText = (getDb().prepare('SELECT requestPayload FROM ledger WHERE tenantId = ?').all('or03') as Array<{ requestPayload: string }>).map((r) => r.requestPayload).join('\n');
      assert.ok(!ledgerText.includes('Central Ave') && !ledgerText.includes('robbie@ronin.example'), 'field values never reach the ledger');
      const source = readFileSync(join(root, 'server', 'src', 'runtime', 'outbound', 'config.ts'), 'utf8');
      assert.ok(!/\bDELETE\b|\bUPDATE\b/.test(source), 'config.ts has no DELETE or UPDATE');
      return `bad link/cap/CRLF/spacing/id/key → 400 with field · versions 1, 2 · stale version → 409 · 2 ledger rows, no values`;
    });

    await step('OR04 arm: incomplete → 409 OUTBOUND_NOT_CONFIGURED; complete → ARMED; from TRIPPED wrong readback 409, right one ARMED', async () => {
      await call('PATCH', '/config', { tenant: 'or04', body: { yourBusiness: FULL_CONFIG.yourBusiness } });
      const early = await call('POST', '/arm', { tenant: 'or04', body: { readback: '' } });
      assert.equal(`${early.status}:${early.json.error}`, '409:OUTBOUND_NOT_CONFIGURED');
      assert.equal(control.getOutboundControl('or04').state, 'STOPPED');
      await call('PATCH', '/config', { tenant: 'or04', body: FULL_CONFIG });
      const armed = await call('POST', '/arm', { tenant: 'or04', body: { readback: '' } });
      assert.equal(armed.status, 200);
      assert.equal(armed.json.data.control.state, 'ARMED');
      control.tripOutbound('or04', '3 hard bounces in the last 12 sends (the limit is 3)');
      const wrong = await call('POST', '/arm', { tenant: 'or04', body: { readback: 'something else' } });
      assert.equal(`${wrong.status}:${wrong.json.error}`, '409:ARM_READBACK_MISMATCH');
      assert.equal(control.getOutboundControl('or04').state, 'TRIPPED');
      const right = await call('POST', '/arm', { tenant: 'or04', body: { readback: '3 hard bounces in the last 12 sends (the limit is 3)' } });
      assert.equal(right.status, 200);
      assert.equal(right.json.data.control.state, 'ARMED');
      return `incomplete 409 · complete ARMED · tripped: wrong 409, right ARMED`;
    });

    await step('OR05 tests: 201, repeat 409 DECLARATION_IMMUTABLE, volume 0 → 400, unknown segment → 409 SEGMENT_NOT_CONFIGURED', async () => {
      await call('PATCH', '/config', { tenant: 'or05', body: { ...FULL_CONFIG, segments: [SEGMENT, { ...SEGMENT, campaignId: 'camp-2' }] } });
      const body = { segmentId: 'seg-hvac', campaignId: 'camp-1', hypothesis: 'HVAC owners reply above 2%', testVolume: 40, rules: RULES };
      const made = await call('POST', '/tests', { tenant: 'or05', body });
      assert.equal(made.status, 201);
      assert.equal(made.json.data.declaration.declaredBy, 'owner-robbie');
      const again = await call('POST', '/tests', { tenant: 'or05', body });
      assert.equal(`${again.status}:${again.json.error}`, '409:DECLARATION_IMMUTABLE');
      const zero = await call('POST', '/tests', { tenant: 'or05', body: { ...body, campaignId: 'camp-2', testVolume: 0 } });
      assert.equal(`${zero.status}:${zero.json.error}`, '400:TEST_VOLUME_OUT_OF_RANGE');
      const unknown = await call('POST', '/tests', { tenant: 'or05', body: { ...body, segmentId: 'seg-roofers' } });
      assert.equal(`${unknown.status}:${unknown.json.error}`, '409:SEGMENT_NOT_CONFIGURED');
      const snap = snapshot.buildOutboundSnapshot('or05');
      assert.equal(snap.tests.length, 1);
      assert.equal(snap.tests[0]!.verdict, 'INSUFFICIENT_SAMPLE');
      assert.equal(snap.tests[0]!.rule, 'bounceRate > 3% (min 20) / positiveReplyRate < 2% (min 40)');
      return `201 · 409 immutable · 400 volume · 409 unknown segment · snapshot test ${snap.tests[0]!.verdict}`;
    });

    await step('OR06 approve: wrong hash → 409, 0 APPROVED; right hash → transmitted:false, N APPROVED, 0 SENT', async () => {
      await configureAndArm('or06');
      const b = stage('or06', 3);
      const wrong = await call('POST', '/batch/approve', { tenant: 'or06', body: { batchId: b.batchId, manifestHash: 'f'.repeat(64) } });
      assert.equal(`${wrong.status}:${wrong.json.error}`, '409:BATCH_MANIFEST_MISMATCH');
      assert.equal(events('or06', 'APPROVED'), 0);
      const shown = (await call('GET', '/snapshot', { tenant: 'or06' })).json.data;
      assert.equal(shown.batch.manifestHash, b.manifestHash);
      assert.deepEqual(shown.batch.items.map((i: { number: number }) => i.number), [1, 2, 3]);
      assert.ok(shown.batch.items[0].body.endsWith(IDENTITY.unsubscribeLine), 'the frozen body carries the footer');
      const ok = await call('POST', '/batch/approve', { tenant: 'or06', body: { batchId: shown.batch.batchId, manifestHash: shown.batch.manifestHash } });
      assert.equal(ok.status, 200);
      assert.equal(ok.json.data.approval.transmitted, false);
      assert.equal(ok.json.data.approval.approvedBy, 'owner-robbie');
      assert.equal(ok.json.data.snapshot.batch.status, 'APPROVED');
      assert.equal(events('or06', 'APPROVED'), 3);
      assert.equal(events('or06', 'SENT'), 0);
      return `wrong 409 (0 APPROVED) · right → transmitted:${ok.json.data.approval.transmitted}, APPROVED ${events('or06', 'APPROVED')}, SENT ${events('or06', 'SENT')}`;
    });

    await step('OR07 drop: new id + hash, old SUPERSEDED, the old hash then 409 BATCH_NOT_STAGED; a stale drop hash → 409 MISMATCH', async () => {
      await configureAndArm('or07');
      const b = stage('or07', 3);
      const stale = await call('POST', '/batch/drop', { tenant: 'or07', body: { batchId: b.batchId, itemId: b.items[1]!.itemId, manifestHash: 'e'.repeat(64) } });
      assert.equal(`${stale.status}:${stale.json.error}`, '409:BATCH_MANIFEST_MISMATCH');
      const dropped = await call('POST', '/batch/drop', { tenant: 'or07', body: { batchId: b.batchId, itemId: b.items[1]!.itemId, manifestHash: b.manifestHash } });
      assert.equal(dropped.status, 200);
      assert.notEqual(dropped.json.data.batchId, b.batchId);
      assert.notEqual(dropped.json.data.manifestHash, b.manifestHash);
      assert.equal(dropped.json.data.itemCount, 2);
      assert.equal(snapshot.readBatchHeader('or07', b.batchId)?.status, 'SUPERSEDED');
      const old = await call('POST', '/batch/approve', { tenant: 'or07', body: { batchId: b.batchId, manifestHash: b.manifestHash } });
      assert.equal(`${old.status}:${old.json.error}`, '409:BATCH_NOT_STAGED');
      assert.equal(events('or07', 'APPROVED'), 0);
      const missing = await call('POST', '/batch/drop', { tenant: 'or07', body: { batchId: dropped.json.data.batchId, itemId: 'obt_nope', manifestHash: dropped.json.data.manifestHash } });
      assert.equal(`${missing.status}:${missing.json.error}`, '404:ITEM_NOT_FOUND');
      return `stale 409 · new batch ${String(dropped.json.data.manifestHash).slice(0, 8)} (2 items) · old SUPERSEDED · old hash 409 · unknown item 404`;
    });

    await step('OR08 another x-tenant-id → 403; a CUSTOMER role → 403 forbidden', async () => {
      const other = await call('POST', '/stop', { tenant: 'or01', headers: { 'x-tenant-id': 'or06' }, body: {} });
      assert.equal(`${other.status}:${other.json.error}`, '403:TENANT_ACCESS_DENIED');
      const queried = await call('GET', '/snapshot?tenantId=or06', { tenant: 'or01' });
      assert.equal(queried.status, 403);
      const customer = await call('GET', '/snapshot', { tenant: 'or01', headers: { 'x-test-role': 'CUSTOMER' } });
      assert.equal(`${customer.status}:${customer.json.error}`, '403:forbidden');
      assert.equal(control.getOutboundControl('or06').state, 'ARMED', 'the cross-tenant stop changed nothing');
      return `cross-tenant header 403 · cross-tenant query 403 · CUSTOMER 403`;
    });

    await step('OR09 the guard covers /api/outbound mutations but not /stop; index.ts mounts it after the guard, ROOT only', () => {
      assert.equal(isGuardedMutation('POST', '/api/outbound/batch/approve'), true);
      assert.equal(isGuardedMutation('PATCH', '/api/outbound/config'), true);
      assert.equal(isGuardedMutation('POST', '/api/outbound/arm'), true);
      assert.equal(isGuardedMutation('POST', '/api/outbound/stop'), false);
      assert.equal(isGuardedMutation('POST', '/api/outbound/stop/'), false);
      assert.equal(isGuardedMutation('GET', '/api/outbound/snapshot'), false);
      const lines = readFileSync(join(root, 'server', 'src', 'index.ts'), 'utf8').split('\n');
      const guard = lines.findIndex((l) => /^\s*app\.use\(localProcessMutationGuard\);\s*$/.test(l));
      const mount = lines.findIndex((l) => /app\.use\('\/api\/outbound',/.test(l));
      assert.ok(guard >= 0 && mount > guard, `guard line ${guard + 1}, mount line ${mount + 1}`);
      assert.match(lines[mount]!, /app\.use\('\/api\/outbound', authSessionMiddleware, requireRoles\(\['ROOT'\]\)/);
      assert.match(lines[mount]!, /lazyRouter\(\(\) => import\('\.\/routes\/outbound\.js'\), \(m\) => m\.outboundRouter\)/);
      return `guarded: approve/config/arm · open: stop · mount at index.ts:${mount + 1} after the guard at :${guard + 1}`;
    });

    await step('OR10 stand down stops an ARMED outbound ("stand down"); arming device control leaves it STOPPED; TRIPPED stays TRIPPED', async () => {
      const { registerAuthoritySpine } = await import('../../server/src/runtime/control-surface/authority/register.js');
      const { registerOutboundStandDown } = await import('../../server/src/runtime/outbound-stand-down.js');
      const { nonePrincipal } = await import('../../server/src/runtime/control-surface/contracts.js');
      const spine = registerAuthoritySpine({ startTimers: false, bootExpiry: false });
      const off = registerOutboundStandDown();
      try {
        await configureAndArm('or10');
        assert.equal(control.getOutboundControl('or10').state, 'ARMED');
        const owner = { ...nonePrincipal('or10', 'owner-robbie', 'desktop_nonce', true), kind: 'operator_typed' as const };
        const down = spine.broker.setArmed({ tenantId: 'or10', armed: false, principal: owner, reason: 'dock' });
        assert.equal(down.ok, true);
        const afterDown = control.getOutboundControl('or10');
        assert.equal(afterDown.state, 'STOPPED');
        assert.match(afterDown.reason, /stand down/);
        const up = spine.broker.setArmed({ tenantId: 'or10', armed: true, principal: owner, reason: 'arm' });
        assert.equal(up.ok, true);
        assert.equal(control.getOutboundControl('or10').state, 'STOPPED', 'arming device control never re-arms outbound');
        await configureAndArm('or10b');
        control.tripOutbound('or10b', 'the CRM says sending is not safe: test');
        spine.broker.setArmed({ tenantId: 'or10b', armed: false, principal: owner, reason: 'voice' });
        const tripped = control.getOutboundControl('or10b');
        assert.equal(tripped.state, 'TRIPPED');
        assert.equal(tripped.reason, 'the CRM says sending is not safe: test');
        return `ARMED → ${afterDown.state} ("${afterDown.reason}") · re-arm device → still STOPPED · TRIPPED stays TRIPPED`;
      } finally {
        off();
        spine.stop();
      }
    });

    await step('OR11 R04: runtime/outbound/* and the slice-2 local files import no transport, CRM module, send gate, socket module or fetch(', () => {
      const outboundDir = join(root, 'server', 'src', 'runtime', 'outbound');
      const local = [
        ...readdirSync(outboundDir).filter((f) => f.endsWith('.ts')).map((f) => join(outboundDir, f)),
        join(root, 'server', 'src', 'runtime', 'control-plane', 'scheduled-job-handlers.ts'),
        join(root, 'server', 'src', 'runtime', 'outreach-voice.ts'),
        join(root, 'server', 'src', 'runtime', 'outreach-voice-plan.ts'),
        join(root, 'server', 'src', 'runtime', 'outbound-stand-down.ts'),
        join(root, 'server', 'src', 'routes', 'outbound.ts'),
      ];
      const importish = /^\s*(import|export)\b|import\(|require\(|fetch\s*\(/;
      const forbidden = /gmail-send-transport|ronin-crm-mcp|comms-send-gate|['"](?:node:)?(?:http|https|net|tls|dns|dgram)['"]|\bfetch\s*\(/;
      const offenders = local.filter((f) => readFileSync(f, 'utf8').split('\n').some((line) => importish.test(line) && forbidden.test(line)));
      assert.deepEqual(offenders, []);
      // Transitive (slice 2 rework, L4): every module reachable from these files through static value imports.
      const STATIC = /(?:^|\n)[ \t]*(import|export)[ \t]+(type[ \t]+)?(?:[^'";]*?[ \t\n]from[ \t]+)?['"]([^'"\n]+)['"]/g;
      const parent = new Map<string, string | null>(local.map((f) => [f, null]));
      const queue = [...local];
      const external = new Map<string, string>();
      while (queue.length) {
        const file = queue.shift()!;
        for (const m of readFileSync(file, 'utf8').matchAll(STATIC)) {
          if (m[2]) continue;
          const spec = m[3]!;
          if (!spec.startsWith('.')) { if (!external.has(spec)) external.set(spec, file); continue; }
          const base = resolve(dirname(file), spec);
          const target = [base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), `${base}.ts`, join(base, 'index.ts')].find((c) => existsSync(c));
          if (target && !parent.has(target)) { parent.set(target, file); queue.push(target); }
        }
      }
      const chain = (f: string): string => { const out: string[] = []; for (let c: string | null | undefined = f; c; c = parent.get(c)) out.unshift(c.slice(root.length + 1)); return out.join(' -> '); };
      const reached = [...parent.keys()].filter((f) => /gmail-send-transport|comms-send-gate|ronin-crm-mcp|device-location\.ts$|native-web-fetch|pinned-http/.test(f)).map(chain);
      const sockets = [...external].filter(([spec]) => /^(?:node:)?(?:http|https|http2|net|tls|dns|dgram)$/.test(spec)).map(([spec, from]) => `${chain(from)} -> ${spec}`);
      assert.deepEqual([...reached, ...sockets], []);
      for (const f of ['config.ts', 'snapshot.ts', 'events.ts', 'board-presence.ts']) assert.ok(local.some((p) => p.endsWith(join('outbound', f))), `${f} is scanned`);
      // The tick is the one file allowed the CRM module (read-only deliverability), and it lives outside runtime/outbound/.
      const tick = readFileSync(join(root, 'server', 'src', 'runtime', 'outbound-daily-tick.ts'), 'utf8').split('\n').filter((l) => importish.test(l));
      assert.ok(!tick.some((l) => /gmail-send-transport|comms-send-gate|['"](?:node:)?(?:http|https|net|tls|dns|dgram)['"]|\bfetch\s*\(/.test(l)), 'the tick imports no transport, send gate or socket');
      assert.ok(tick.some((l) => /ronin-crm-mcp/.test(l)));
      return `${local.length} files clean · closure ${parent.size} modules, externals ${[...external.keys()].sort().join(' ')} · the tick imports only the CRM reader`;
    });

    await step('OR12 mapOutboundError: every §3.3 code → its status; a FAIL_CLOSED-wrapped code still maps; unknown → 500', () => {
      const table: Array<[string, number]> = [
        ['INVALID_BODY', 400], ['CONFIG_INVALID', 400], ['DECLARATION_NEEDS_SEGMENT_AND_CAMPAIGN', 400], ['HYPOTHESIS_REQUIRED', 400], ['TEST_VOLUME_OUT_OF_RANGE', 400],
        ['NO_KILL_RULES', 400], ['INVALID_KILL_RULE', 400], ['TEST_VOLUME_BELOW_MIN_SAMPLE', 400], ['BATCH_APPROVAL_REQUIRES_A_NAMED_HUMAN', 400], ['ARM_REQUIRES_A_NAMED_HUMAN', 400],
        ['DECLARATION_REQUIRES_A_NAMED_HUMAN', 400], ['DROP_REQUIRES_A_NAMED_HUMAN', 400], ['TENANT_ACCESS_DENIED', 403],
        ['BATCH_NOT_FOUND', 404], ['ITEM_NOT_FOUND', 404],
        ['OUTBOUND_STOPPED', 409], ['STOP_CONDITION_TRIPPED', 409], ['BATCH_NOT_STAGED', 409], ['BATCH_EXPIRED', 409], ['BATCH_MANIFEST_MISMATCH', 409], ['BATCH_EMPTY', 409],
        ['DRAFT_ALREADY_BATCHED', 409], ['ARM_READBACK_MISMATCH', 409], ['OUTBOUND_NOT_CONFIGURED', 409], ['SEGMENT_NOT_CONFIGURED', 409], ['DECLARATION_IMMUTABLE', 409],
        ['DECLARATION_AFTER_RESULTS', 409], ['CONFIG_CONFLICT', 409],
        ['COMPLIANCE_INCOMPLETE', 422], ['BATCH_CONTAINS_INELIGIBLE', 422],
      ];
      const wrong = table.filter(([code, status]) => { const m = mapOutboundError(new Error(code)); return m.status !== status || m.code !== code; });
      assert.deepEqual(wrong, []);
      const wrapped = mapOutboundError(new Error('FAIL_CLOSED: governed mutation failed …DRAFT_ALREADY_BATCHED'));
      assert.deepEqual([wrapped.status, wrapped.code], [409, 'DRAFT_ALREADY_BATCHED']);
      assert.equal(mapOutboundError(new Error('BATCH_NOT_STAGEABLE')).status, 500, 'whole-word match only');
      const unknown = mapOutboundError(new Error('disk on fire'));
      assert.deepEqual([unknown.status, unknown.code], [500, 'OUTBOUND_UNAVAILABLE']);
      const field = mapOutboundError(new OutboundConfigError('bookingLink', 'must be https'));
      assert.deepEqual([field.status, field.code, field.field], [400, 'CONFIG_INVALID', 'bookingLink']);
      return `${table.length} codes · wrapped DRAFT_ALREADY_BATCHED → 409 · unknown → 500 · field carried`;
    });

    await step('OR13 the business zone is configuration: no config zone and no device zone → arm refused with timezone missing; the device zone is the default; a named zone wins', async () => {
      const { timezone: _none, ...noZone } = FULL_CONFIG;
      const saved = await call('PATCH', '/config', { tenant: 'or13', body: noZone });
      assert.equal(saved.status, 200);
      assert.deepEqual(saved.json.data.missing, ['timezone']);
      const refused = await call('POST', '/arm', { tenant: 'or13', body: { readback: '' } });
      assert.equal(`${refused.status}:${refused.json.error}`, '409:OUTBOUND_NOT_CONFIGURED');
      assert.match(String(refused.json.message), /timezone/);
      assert.equal(control.getOutboundControl('or13').state, 'STOPPED');
      try {
        __setDeviceTimezoneForTests(() => 'Europe/London');
        const snap = (await call('GET', '/snapshot', { tenant: 'or13' })).json.data;
        assert.deepEqual(snap.config.missing, [], 'the device zone is the default');
        assert.equal(snap.timezone, 'Europe/London', 'the board shows times in the business zone');
        assert.equal(snap.preparedFor, '2026-10-06', '14:00Z is 15:00 in London on 6 Oct');
        nowMs = Date.parse('2026-10-06T23:30:00.000Z');
        assert.equal(snapshot.buildOutboundSnapshot('or13').preparedFor, '2026-10-07', '23:30Z is 00:30 on 7 Oct in London (BST)');
        nowMs = T0;
        await call('PATCH', '/config', { tenant: 'or13', body: { timezone: 'Asia/Tokyo' } });
        nowMs = Date.parse('2026-10-06T16:00:00.000Z');
        assert.equal(snapshot.buildOutboundSnapshot('or13').preparedFor, '2026-10-07', 'the named zone (Tokyo, 01:00 on 7 Oct) wins over the device');
        const armed = await call('POST', '/arm', { tenant: 'or13', body: { readback: '' } });
        assert.equal(armed.json.data?.control?.state, 'ARMED');
      } finally {
        nowMs = T0;
        __setDeviceTimezoneForTests(() => null);
      }
      return `no zone → 409 (missing timezone) · device Europe/London → missing [] · config Asia/Tokyo wins · ARMED`;
    });

    await step('OR14 events/skip: guarded, ROOT only; nothing held 409; another id 409 and nothing moves; the held id → DECISION (event + owner), cursor past exactly it, heldEvent cleared', async () => {
      const ds = await import('../../server/src/runtime/outbound/dispatch-store.js');
      assert.equal(isGuardedMutation('POST', '/api/outbound/events/skip'), true, 'the skip is a guarded mutation (only /stop is exempt)');
      ds.ensureCrmSync('or14');
      ds.advanceEventsCursor('or14', 3);
      const none = await call('POST', '/events/skip', { tenant: 'or14', body: { eventId: 'complaint:x' } });
      assert.equal(`${none.status}:${none.json.error}`, '409:NOTHING_HELD');
      // The ingester holds on seq 5 (an unknown kind fails closed): the snapshot names it for the owner.
      ds.holdEventsCursor('or14', 'complaint:x', 'UNKNOWN_KIND: complaint', 5, 'complaint');
      const before = await call('GET', '/snapshot', { tenant: 'or14' });
      assert.deepEqual(before.json.data.dispatch.heldEvent, { id: 'complaint:x', kind: 'complaint', why: 'UNKNOWN_KIND: complaint', seq: 5 });
      const customer = await call('POST', '/events/skip', { tenant: 'or14', headers: { 'x-test-role': 'CUSTOMER' }, body: { eventId: 'complaint:x' } });
      assert.equal(`${customer.status}:${customer.json.error}`, '403:forbidden');
      const missing = await call('POST', '/events/skip', { tenant: 'or14', body: {} });
      assert.equal(`${missing.status}:${missing.json.error}`, '400:INVALID_BODY');
      const wrong = await call('POST', '/events/skip', { tenant: 'or14', body: { eventId: 'complaint:y' } });
      assert.equal(`${wrong.status}:${wrong.json.error}`, '409:EVENT_NOT_HELD');
      assert.equal(ds.readCrmSync('or14').eventsSeq, 3, 'a refused skip moves nothing');
      assert.equal(ds.readCrmSync('or14').eventsHeldId, 'complaint:x');
      assert.equal(ledgerKinds('or14', 'outbound.crm-ingest.skipped'), 0);
      const ok = await call('POST', '/events/skip', { tenant: 'or14', body: { eventId: 'complaint:x' } });
      assert.equal(ok.status, 200);
      assert.deepEqual(ok.json.data.skipped, { ok: true, eventId: 'complaint:x', seq: 5, kind: 'complaint' });
      const sync = ds.readCrmSync('or14');
      assert.equal(sync.eventsSeq, 5, 'past exactly the held event');
      assert.equal(sync.eventsHeldId, null);
      assert.equal(ok.json.data.snapshot.dispatch.heldEvent, null);
      const rows = (getDb().prepare('SELECT userId, recordType, requestPayload FROM ledger WHERE tenantId = ?').all('or14') as Array<{ userId: string; recordType: string; requestPayload: string }>)
        .map((r) => ({ ...r, p: JSON.parse(r.requestPayload) as Record<string, unknown> })).filter((r) => r.p.kind === 'outbound.crm-ingest.skipped');
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.recordType, 'DECISION');
      assert.equal(rows[0]!.userId, 'owner-robbie');
      assert.equal(rows[0]!.p.eventId, 'complaint:x');
      assert.equal(rows[0]!.p.skippedBy, 'owner-robbie');
      assert.equal(rows[0]!.p.eventKind, 'complaint');
      const again = await call('POST', '/events/skip', { tenant: 'or14', body: { eventId: 'complaint:x' } });
      assert.equal(`${again.status}:${again.json.error}`, '409:NOTHING_HELD');
      assert.equal(ds.readCrmSync('or14').eventsSeq, 5);
      // A row the feed gave without a seq cannot be skipped exactly: refused, nothing moves.
      ds.holdEventsCursor('or14', 'seq:?', 'NO_SEQ', null, null);
      const noSeq = await call('POST', '/events/skip', { tenant: 'or14', body: { eventId: 'seq:?' } });
      assert.equal(`${noSeq.status}:${noSeq.json.error}`, '409:EVENT_HAS_NO_SEQ');
      assert.equal(ds.readCrmSync('or14').eventsSeq, 5);
      return `nothing 409 · CUSTOMER 403 · no id 400 · other id 409 (cursor 3) · held id 200 → DECISION by owner-robbie, cursor 3 → 5 · again 409 · no seq 409`;
    });

    await step('ORZZ hermetic: fetch 0, CRM calls 0, non-loopback sockets 0, SENT events 0', () => {
      assert.equal(networkCalls, 0);
      assert.equal(crmCalls, 0);
      assert.deepEqual(externalSockets, []);
      assert.equal(count("SELECT COUNT(*) AS n FROM ob_events WHERE kind = 'SENT'"), 0);
      return `fetch ${networkCalls} · CRM ${crmCalls} · external sockets ${externalSockets.length} · SENT 0`;
    });
  } finally {
    server.closeAllConnections?.();
    server.close();
    __setRoninCrmForTests(undefined);
  }
  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
