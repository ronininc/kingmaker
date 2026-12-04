#!/usr/bin/env tsx
/**
 * OUTBOUND DAILY JOB (remake belt "autonomous except the send", slice 1, architecture §5.7)
 *
 *   J01–J15  find → screen → draft → plan → freeze → stage, only when ARMED, once per day, inside a
 *            pre-declared test with volume left; the verifier is paid only for what the free rules let
 *            through; warm reply drafts go first; an incomplete CAN-SPAM identity blocks the batch. Review
 *            rework: two inboxes under one contact key are two touches (J10), a past day is refused (J11),
 *            a duplicated segment runs once (J12), a draft is never staged twice and a declined one is
 *            discarded (J13), no line break survives into a subject (J14), a later "let's talk" lifts an
 *            earlier "not now" hold so the booking reply is staged (J15, review rework 2). Slice 3: every staged item
 *            carries fromAddress, a fresh unsubscribe token and the footer link inside the hash, and a drop keeps
 *            them byte for byte (J16); the paid verifier is capped per run, VERIFIER_CAP_REACHED (J17); with the CRM lane on,
 *            a booking reply whose reply did not come through the CRM is held out THREAD_NOT_FROM_CRM and its draft
 *            discarded, while one under an ingested CRM reply is staged (J18); the footer the job drafts passes the
 *            dispatch gate and the CRM's own checkSealed on the exact unsubscribe link (J19); a CRM sender pause
 *            never trips the run, a tripped breaker still does (J20).
 *   H01–H05  the async scheduled-job registry: registered kinds are awaited, unregistered kinds are
 *            completed exactly as before, a throwing handler is reported and its recurring job rescheduled;
 *            the outbound job runs once per Phoenix day on the clock's date with a fresh CRM read (H03), a
 *            missing CRM readout trips (H04), unregistered jobs never wait on a handler and a cadence-less
 *            recurring job cannot loop (H05).
 *
 * Hermetic: SQLite under a temp dir, a pinned outbound clock, an in-memory Lead Engine and verifier, and
 * fetch replaced by a spy that must stay at 0. Nothing is transmitted: SENT rows here are fixtures.
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/outbound-daily-job/run.ts
 */
import assert from 'node:assert/strict';
import { bootstrapMetaGovernanceStorage, createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import { FAKE_UNSUBSCRIBE_URL_PREFIX, fakeCheckSealed } from '../outbound-dispatch/fake-crm.js';

initMetaGovernanceTestRuntime('solomon-outbound-daily-job-');

let networkCalls = 0;
globalThis.fetch = (async () => { networkCalls += 1; throw new Error('NETWORK_FORBIDDEN_IN_THIS_SUITE'); }) as typeof fetch;

const T0 = Date.parse('2026-10-06T12:45:00.000Z'); // Tue 6 Oct 2026, 05:45 in Phoenix
let nowMs = T0;
const iso = (ms: number): string => new Date(ms).toISOString();
const DAY = 86_400_000;
const TODAY = '2026-10-06';

// Slice 2: the business day is the tenant's configured zone (never a hard-coded default in server code);
// these fixtures configure Phoenix, so every expected instant below is unchanged.
const BUSINESS_TZ = 'America/Phoenix';
const IDENTITY = { fromName: 'Robbie at Ronin', postalAddress: '100 N Central Ave, Phoenix, AZ 85004', unsubscribeLine: 'Reply "unsubscribe" and I will not email you again.' };
const HEALTHY = { verifierConfigured: true, heldUnverified: 0, bounceRate: 0.01, breakerTripped: false, sendPausedUntil: null };
const MAILBOX = { mailboxId: 'm1', address: 'robbie@ronin.example', dailyCap: 25, minSpacingSec: 180, window: { startMinute: 9 * 60, endMinute: 17 * 60 }, timezone: BUSINESS_TZ };
const RULES = [
  { metric: 'bounceRate' as const, op: '>' as const, threshold: 0.03, minSample: 20 },
  { metric: 'positiveReplyRate' as const, op: '<' as const, threshold: 0.02, minSample: 40 },
];

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON OUTBOUND DAILY JOB');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const store = await import('../../server/src/runtime/outbound/store.js');
  const control = await import('../../server/src/runtime/outbound/control.js');
  const suppression = await import('../../server/src/runtime/outbound/suppression.js');
  const ledger = await import('../../server/src/runtime/outbound/attribution-ledger.js');
  const kill = await import('../../server/src/runtime/outbound/kill-rules.js');
  const batches = await import('../../server/src/runtime/outbound/outreach-batch.js');
  const replies = await import('../../server/src/runtime/outbound/reply-router.js');
  const job = await import('../../server/src/runtime/outbound/daily-job.js');
  const registry = await import('../../server/src/runtime/control-plane/scheduled-job-handlers.js');
  const scheduler = await import('../../server/src/runtime/control-plane/scheduler.js');
  const { LeadRecord } = await import('../../server/src/apps/leadengine/lead-record.js');
  const { getDb } = await import('../../server/src/storage/db.js');
  type FindLeads = import('../../server/src/runtime/outbound/daily-job.js').FindLeads;
  type VerifyEmail = import('../../server/src/runtime/outbound/daily-job.js').VerifyEmail;
  type SegmentPlan = import('../../server/src/runtime/outbound/daily-job.js').SegmentPlan;
  type LeadRecordT = InstanceType<typeof LeadRecord>;

  store.__setOutboundClock(() => new Date(nowMs));

  const step = async (name: string, fn: () => Promise<string> | string): Promise<void> => {
    try { harness.check(name, true, await fn()); } catch (error) { harness.check(name, false, error instanceof Error ? error.message : String(error)); }
  };
  const count = (sql: string, ...args: string[]): number => Number((getDb().prepare(sql).get(...args) as { n: number }).n);
  const events = (tenant: string, kind: string): number => count('SELECT COUNT(*) AS n FROM ob_events WHERE tenant_id = ? AND kind = ?', tenant, kind);
  const ledgerRows = (tenant: string, kind: string): Array<Record<string, unknown>> =>
    (getDb().prepare('SELECT requestPayload FROM ledger WHERE tenantId = ? ORDER BY rowid ASC').all(tenant) as Array<{ requestPayload: string }>)
      .map((r) => JSON.parse(r.requestPayload) as Record<string, unknown>).filter((p) => p.kind === kind);

  // ── fixtures ───────────────────────────────────────────────────────────────────────────────────
  const lead = (n: number, o: { observed?: string[]; pattern?: string[] } = {}): LeadRecordT => {
    const rec = new LeadRecord({
      businessName: `Lead ${n} Heating & Air`, osmId: `node/${n}`, domain: `l${n}.example`, website: `https://l${n}.example`, city: 'Phoenix',
      emails: [...(o.observed ?? []), ...(o.pattern ?? [])], patternEmails: [...(o.pattern ?? [])],
    });
    rec.stamp('businessName', 'OpenStreetMap (Overpass)', `https://www.openstreetmap.org/node/${n}`);
    rec.stamp('website', 'OpenStreetMap (Overpass)', `https://www.openstreetmap.org/node/${n}`);
    return rec;
  };
  const finderCalls: string[] = [];
  const finder = (bySegmentTarget: Record<string, LeadRecordT[]>): FindLeads => async (r) => {
    finderCalls.push(r.target);
    assert.ok(r.enrichTopN <= 30 && r.finalLeadCount <= 20, '8 GB limits are passed to the Lead Engine');
    return { leads: bySegmentTarget[r.target] ?? [], blocked: false, blockReason: '', acquisitionFailed: false, acquisitionFailureReason: '', coverageNotes: [] };
  };
  const callsFor = (target: string): number => finderCalls.filter((t) => t === target).length;
  const verifierCalls: string[] = [];
  const DELIVERABLE = new Set<string>();
  const verifier: VerifyEmail = async (address) => {
    verifierCalls.push(address);
    const verdict = DELIVERABLE.has(address) ? 'deliverable' : address.startsWith('info@l4') ? 'risky' : 'unknown';
    return { verdict, costMicros: 2500, source: 'fake-verifier' };
  };
  const deliverable = (...addresses: string[]): void => { for (const a of addresses) DELIVERABLE.add(a); };
  const deps = (findLeads: FindLeads, over: Partial<Parameters<typeof job.runDailyOutboundJob>[1]> = {}) =>
    ({ findLeads, verifyEmail: verifier, mailboxes: [MAILBOX], senderIdentity: IDENTITY, crmDeliverability: HEALTHY, ...over });
  const seg = (segmentId: string, target: string, campaignId = 'camp-1'): SegmentPlan => ({ segmentId, campaignId, target, area: 'Phoenix AZ' });
  const declare = (tenant: string, segmentId: string, testVolume = 100, campaignId = 'camp-1') =>
    kill.declareSegmentTest({ tenantId: tenant, segmentId, campaignId, hypothesis: `${segmentId} replies positively above 2%`, testVolume, rules: RULES, declaredBy: 'robbie' });
  const sent = (tenant: string, id: string, address: string, when: string, o: { segmentId?: string; campaignId?: string; bounced?: boolean } = {}): void => {
    ledger.appendOutboundEvent({ tenantId: tenant, kind: 'STAGED', touchId: id, source: 'local', occurredAt: when, segmentId: o.segmentId ?? 'seg-old', campaignId: o.campaignId ?? 'camp-0', address, contactKey: id });
    ledger.appendOutboundEvent({ tenantId: tenant, kind: 'SENT', touchId: id, source: 'crm', occurredAt: when, providerEventId: `sent-${id}`, providerMessageId: `msg-${id}`, mailboxId: 'm1' });
    if (o.bounced) ledger.appendOutboundEvent({ tenantId: tenant, kind: 'BOUNCED', touchId: id, source: 'crm', occurredAt: when, providerEventId: `bounce-${id}`, replyDisposition: 'BOUNCE_HARD' });
  };
  const run = (tenant: string, segments: SegmentPlan[], d: ReturnType<typeof deps>) =>
    job.runDailyOutboundJob({ tenantId: tenant, preparedFor: TODAY, timezone: BUSINESS_TZ, yourBusiness: 'Ronin, local marketing for home-service businesses', segments }, d);

  // ── J01–J02 ────────────────────────────────────────────────────────────────────────────────────
  const J1 = 'j01';
  control.armOutbound(J1, 'robbie', '');
  declare(J1, 'seg-hvac');
  suppression.recordSuppression({ tenantId: J1, key: 'sam@l5.example', reason: 'UNSUBSCRIBE', source: 'reply-router:gmail', evidenceRef: 'reply:old' });
  sent(J1, 'j01-old-l7', 'pat@l7.example', iso(T0 - 10 * DAY)); // L7 was mailed 10 days ago, in another campaign
  deliverable('jane@l1.example', 'bob@l2.example', 'pat@l7.example', 'sam@l5.example');
  const j01Leads = [
    lead(1, { observed: ['jane@l1.example'] }),
    lead(2, { observed: ['bob@l2.example'] }),
    lead(3, { pattern: ['info@l3.example'] }),
    lead(4, { pattern: ['info@l4.example'] }),
    lead(5, { observed: ['sam@l5.example'] }),
    lead(6),
    lead(7, { observed: ['pat@l7.example'] }),
  ];
  const j01Finder = finder({ 'HVAC contractors': j01Leads });
  let j01Batch: Awaited<ReturnType<typeof run>>['batch'] = null;

  await step('J01 7 leads: found 7, eligible 2, staged 2, excluded {PATTERN_UNVERIFIED 2, SUPPRESSED_UNSUBSCRIBE 1, NO_ADDRESS 1, RECENTLY_CONTACTED 1}, verifierChecks 4, cost 10000, modelCalls 0, STAGED 2, SENT 0', async () => {
    const sentBefore = events(J1, 'SENT');
    const r = await run(J1, [seg('seg-hvac', 'HVAC contractors')], deps(j01Finder));
    assert.equal(r.reason, 'OK');
    assert.equal(r.ran, true);
    const s = r.perSegment[0];
    assert.deepEqual([s.found, s.eligible, s.staged], [7, 2, 2]);
    assert.deepEqual(s.excluded, { PATTERN_UNVERIFIED: 2, SUPPRESSED_UNSUBSCRIBE: 1, NO_ADDRESS: 1, RECENTLY_CONTACTED: 1 });
    const b = r.batch!;
    assert.equal(b.status, 'STAGED');
    assert.match(b.manifestHash, /^[a-f0-9]{64}$/);
    assert.deepEqual([b.totals.verifierChecks, b.totals.verifierCostMicros, b.totals.modelCalls, b.totals.leadEngineRuns], [4, 10000, 0, 1]);
    assert.deepEqual(verifierCalls.slice().sort(), ['bob@l2.example', 'info@l3.example', 'info@l4.example', 'jane@l1.example'], 'never paid for the suppressed or recently contacted address');
    assert.deepEqual(b.items.map((it) => it.to), ['jane@l1.example', 'bob@l2.example']);
    assert.deepEqual(b.items.map((it) => [it.mailboxId, it.plannedAt]), [['m1', '2026-10-06T16:00:00.000Z'], ['m1', '2026-10-06T16:03:00.000Z']], '09:00 and 09:03 in Phoenix');
    assert.ok(b.items.every((it) => it.body.includes(IDENTITY.unsubscribeLine) && it.evidence.some((e) => e.startsWith('businessName from OpenStreetMap'))));
    assert.equal(b.screenedOut.length, 5);
    assert.equal(events(J1, 'STAGED') - 1, 2, 'one STAGED per item (plus the old L7 fixture)');
    assert.equal(events(J1, 'SENT') - sentBefore, 0);
    assert.equal(events(J1, 'APPROVED'), 0);
    j01Batch = b;
    return `found ${s.found} · eligible ${s.eligible} · staged ${s.staged} · ${JSON.stringify(s.excluded)} · verifier ${b.totals.verifierChecks}×/${b.totals.verifierCostMicros}µ$ · SENT +0`;
  });

  await step('J02 a rerun gives ALREADY_STAGED, and findLeads was called once in total', async () => {
    const r = await run(J1, [seg('seg-hvac', 'HVAC contractors')], deps(j01Finder));
    assert.equal(r.reason, 'ALREADY_STAGED');
    assert.equal(r.ran, false);
    assert.equal(r.batch?.batchId, j01Batch?.batchId);
    assert.equal(callsFor('HVAC contractors'), 1);
    return `${r.reason} · findLeads ${callsFor('HVAC contractors')}×`;
  });

  // ── J03–J04: control first ─────────────────────────────────────────────────────────────────────
  await step('J03 a new tenant (no control row) gives OUTBOUND_STOPPED and findLeads is never called', async () => {
    const r = await run('j03', [seg('seg-hvac', 'J03 roofers')], deps(finder({ 'J03 roofers': [lead(31, { observed: ['a@l31.example'] })] })));
    assert.equal(r.reason, 'OUTBOUND_STOPPED');
    assert.equal(r.batch, null);
    assert.equal(callsFor('J03 roofers'), 0);
    return `${r.reason} · findLeads ${callsFor('J03 roofers')}`;
  });

  await step('J04 24/50 hard bounces since armedAt give STOP_CONDITION_TRIPPED and findLeads is never called', async () => {
    nowMs = T0 - 2 * DAY;
    control.armOutbound('j04', 'robbie', '');
    declare('j04', 'seg-hvac');
    nowMs = T0;
    for (let k = 0; k < 50; k += 1) sent('j04', `j04-t${k}`, `p${k}@bounce${k}.example`, iso(T0 - DAY + k * 60_000), { bounced: k < 24 });
    const r = await run('j04', [seg('seg-hvac', 'J04 plumbers')], deps(finder({ 'J04 plumbers': [lead(41, { observed: ['a@l41.example'] })] })));
    assert.equal(r.reason, 'STOP_CONDITION_TRIPPED');
    assert.equal(callsFor('J04 plumbers'), 0);
    const c = control.getOutboundControl('j04');
    assert.equal(c.state, 'TRIPPED');
    assert.match(c.reason, /24\/50/);
    return `${r.reason} · control ${c.state}: "${c.reason}" · findLeads 0`;
  });

  // ── J05–J07: per-segment gates ─────────────────────────────────────────────────────────────────
  await step('J05 an undeclared segment gives NO_DECLARED_TEST 1 and findLeads is never called for it', async () => {
    control.armOutbound('j05', 'robbie', '');
    declare('j05', 'seg-a');
    deliverable('ok@l51.example');
    const r = await run('j05', [seg('seg-a', 'J05 electricians'), seg('seg-b', 'J05 painters')], deps(finder({ 'J05 electricians': [lead(51, { observed: ['ok@l51.example'] })], 'J05 painters': [lead(52, { observed: ['x@l52.example'] })] })));
    assert.equal(r.reason, 'OK');
    assert.deepEqual(r.perSegment[1], { segmentId: 'seg-b', found: 0, eligible: 0, staged: 0, excluded: { NO_DECLARED_TEST: 1 } });
    assert.equal(callsFor('J05 painters'), 0);
    assert.equal(callsFor('J05 electricians'), 1);
    assert.equal(r.batch?.items.length, 1);
    return `seg-b ${JSON.stringify(r.perSegment[1].excluded)} · findLeads painters 0, electricians 1`;
  });

  await step('J06 38/40 sent after declaration, 0 bounces, 5 deliverable leads: staged 2, TEST_VOLUME_EXHAUSTED 3 (and the verifier is paid only twice)', async () => {
    nowMs = T0 - 2 * DAY;
    control.armOutbound('j06', 'robbie', '');
    declare('j06', 'seg-v', 40);
    nowMs = T0;
    for (let k = 0; k < 38; k += 1) sent('j06', `j06-t${k}`, `v${k}@sent${k}.example`, iso(T0 - DAY + k * 60_000), { segmentId: 'seg-v', campaignId: 'camp-1' });
    const five = [61, 62, 63, 64, 65].map((n) => lead(n, { observed: [`owner@l${n}.example`] }));
    deliverable(...five.map((l) => l.emails[0]));
    const before = verifierCalls.length;
    const r = await run('j06', [seg('seg-v', 'J06 landscapers')], deps(finder({ 'J06 landscapers': five })));
    const s = r.perSegment[0];
    assert.equal(r.reason, 'OK');
    assert.equal(s.staged, 2);
    assert.deepEqual(s.excluded, { TEST_VOLUME_EXHAUSTED: 3 });
    assert.equal(verifierCalls.length - before, 2);
    assert.equal(r.batch?.totals.verifierChecks, 2);
    return `staged ${s.staged} · ${JSON.stringify(s.excluded)} · verifier calls ${verifierCalls.length - before}`;
  });

  await step('J07 an FCRA-blocked use gives NOTHING_ELIGIBLE and no batch (and the default Lead Engine seam refuses it with no network)', async () => {
    control.armOutbound('j07', 'robbie', '');
    declare('j07', 'seg-f');
    const r = await run('j07', [seg('seg-f', 'tenant screening for landlords')], deps(finder({})));
    assert.equal(r.reason, 'NOTHING_ELIGIBLE');
    assert.equal(r.batch, null);
    assert.deepEqual(r.perSegment[0].excluded, { LEAD_ENGINE_BLOCKED: 1 });
    assert.equal(callsFor('tenant screening for landlords'), 0, 'refused before any finder runs');
    assert.equal(batches.getLiveBatch('j07', TODAY), null);
    const direct = await job.defaultFindLeads({ runId: 'j07-direct', yourBusiness: 'Ronin', target: 'tenant screening for landlords', area: 'Phoenix AZ', enrichTopN: 30, finalLeadCount: 20 });
    assert.equal(direct.blocked, true);
    assert.equal(direct.leads.length, 0);
    assert.equal(networkCalls, 0);
    return `${r.reason} · ${JSON.stringify(r.perSegment[0].excluded)} · runPipeline blocked=${direct.blocked} · network ${networkCalls}`;
  });

  // ── J08–J09 ────────────────────────────────────────────────────────────────────────────────────
  await step('J08 a pending interested reply draft: 3 items, BOOKING_REPLY first (and approval moves the draft out of the pending pool)', async () => {
    control.armOutbound('j08', 'robbie', '');
    declare('j08', 'seg-hvac');
    const routed = replies.routeReply('j08', { replyId: 'warm-1', from: 'Wes <wes@warm.example>', subject: 'Re: A question for Warm Co', body: "Sounds good, let's talk Thursday.", receivedAt: iso(T0 - 3_600_000), touchId: null, providerEventId: 'gmail-warm-1' },
      { bookingLink: 'https://cal.ronin.example/robbie/20min', senderIdentity: IDENTITY });
    assert.equal(routed.action.kind, 'DRAFTED');
    deliverable('a@l81.example', 'b@l82.example');
    const r = await run('j08', [seg('seg-hvac', 'J08 pool builders')], deps(finder({ 'J08 pool builders': [lead(81, { observed: ['a@l81.example'] }), lead(82, { observed: ['b@l82.example'] })] })));
    const b = r.batch!;
    assert.equal(b.items.length, 3);
    assert.deepEqual(b.items.map((it) => it.kind), ['BOOKING_REPLY', 'FIRST_TOUCH', 'FIRST_TOUCH']);
    assert.equal(b.items[0].to, 'wes@warm.example');
    assert.equal(b.items[0].plannedAt, '2026-10-06T16:00:00.000Z', 'the warm reply gets the first slot');
    assert.match(b.items[0].body, /cal\.ronin\.example\/robbie\/20min/);
    // A booking reply is not a cold touch: its STAGED row carries no segment, so it never counts toward test volume.
    assert.equal(count('SELECT COUNT(*) AS n FROM ob_events WHERE tenant_id = ? AND kind = ? AND touch_id = ? AND segment_id IS NULL', 'j08', 'STAGED', b.items[0].itemId), 1);
    assert.equal(count("SELECT COUNT(*) AS n FROM ob_events WHERE tenant_id = 'j08' AND kind = 'STAGED' AND segment_id = 'seg-hvac'"), 2);
    assert.equal(replies.listPendingReplyDrafts('j08').length, 1, 'still pending until the owner approves');
    batches.approveOutreachBatch({ tenantId: 'j08', batchId: b.batchId, expectedManifestHash: b.manifestHash, approvedBy: 'robbie' });
    assert.equal(replies.listPendingReplyDrafts('j08').length, 0);
    return `${b.items.map((it) => it.kind).join(', ')} · after Send All: 0 pending drafts, SENT ${events('j08', 'SENT')}`;
  });

  await step('J09 an empty postal address gives a BLOCKED_COMPLIANCE batch', async () => {
    control.armOutbound('j09', 'robbie', '');
    declare('j09', 'seg-hvac');
    deliverable('a@l91.example');
    const r = await run('j09', [seg('seg-hvac', 'J09 garage doors')], deps(finder({ 'J09 garage doors': [lead(91, { observed: ['a@l91.example'] })] }), { senderIdentity: { ...IDENTITY, postalAddress: '' } }));
    assert.equal(r.reason, 'OK');
    assert.equal(r.batch?.status, 'BLOCKED_COMPLIANCE');
    assert.equal(events('j09', 'STAGED'), 0);
    assert.throws(() => batches.approveOutreachBatch({ tenantId: 'j09', batchId: r.batch!.batchId, expectedManifestHash: r.batch!.manifestHash, approvedBy: 'robbie' }), /COMPLIANCE_INCOMPLETE/);
    return `batch ${r.batch?.status} · approval COMPLIANCE_INCOMPLETE`;
  });

  // ── J10–J14: review rework ────────────────────────────────────────────────────────────────────
  await step('J10 two inboxes under one contact key (two locations, one domain, no OSM id) are two touches with two ids; dropping one leaves the other', async () => {
    control.armOutbound('j10', 'robbie', '');
    declare('j10', 'seg-hvac');
    const loc = (name: string, email: string): LeadRecordT => {
      const rec = new LeadRecord({ businessName: name, osmId: '', domain: 'coolair.example', website: '', city: 'Phoenix', emails: [email], patternEmails: [] });
      rec.stamp('businessName', 'Google Places', 'https://example.test/places');
      return rec;
    };
    deliverable('north@coolair.example', 'south@coolair.example');
    const r = await run('j10', [seg('seg-hvac', 'J10 franchises')], deps(finder({ 'J10 franchises': [loc('Cool Air North', 'north@coolair.example'), loc('Cool Air South', 'south@coolair.example')] })));
    const b = r.batch!;
    assert.equal(b.items[0].contactKey, b.items[1].contactKey, 'same contact key (domain)');
    assert.equal(new Set(b.items.map((it) => it.itemId)).size, 2);
    assert.equal(events('j10', 'STAGED'), 2);
    const next = batches.dropBatchItem('j10', b.batchId, b.items[0].itemId, 'robbie');
    assert.deepEqual(next.items.map((it) => it.to), ['south@coolair.example']);
    return `ids ${b.items.map((it) => it.itemId.slice(0, 12)).join(' ≠ ')} · STAGED 2 · drop 1 → 1 left`;
  });

  await step('J11 a preparedFor whose Phoenix day has ended gives PREPARED_FOR_IN_THE_PAST before any Lead Engine run or verifier spend', async () => {
    control.armOutbound('j11', 'robbie', '');
    declare('j11', 'seg-hvac');
    const before = verifierCalls.length;
    deliverable('a@l111.example');
    const r = await job.runDailyOutboundJob({ tenantId: 'j11', preparedFor: '2026-10-05', timezone: BUSINESS_TZ, yourBusiness: 'Ronin', segments: [seg('seg-hvac', 'J11 roofers')] }, deps(finder({ 'J11 roofers': [lead(111, { observed: ['a@l111.example'] })] })));
    assert.equal(r.reason, 'PREPARED_FOR_IN_THE_PAST');
    assert.equal(r.batch, null);
    assert.equal(callsFor('J11 roofers'), 0);
    assert.equal(verifierCalls.length, before);
    assert.equal(batches.getLiveBatch('j11', '2026-10-05'), null);
    return `${r.reason} · findLeads 0 · verifier +0`;
  });

  await step('J12 a (segment, campaign) listed twice runs once (DUPLICATE_SEGMENT) and cannot double its remaining volume', async () => {
    nowMs = T0 - 2 * DAY;
    control.armOutbound('j12', 'robbie', '');
    declare('j12', 'seg-d', 20);
    nowMs = T0;
    for (let k = 0; k < 18; k += 1) sent('j12', `j12-t${k}`, `d${k}@done${k}.example`, iso(T0 - DAY + k * 60_000), { segmentId: 'seg-d', campaignId: 'camp-1' });
    let n = 0;
    const fresh: FindLeads = async (r) => {
      finderCalls.push(r.target);
      const leads = [1, 2].map(() => { n += 1; const l = lead(1200 + n, { observed: [`o${n}@dup${n}.example`] }); deliverable(l.emails[0]); return l; });
      return { leads, blocked: false, blockReason: '', acquisitionFailed: false, acquisitionFailureReason: '', coverageNotes: [] };
    };
    const r = await run('j12', [seg('seg-d', 'J12 movers'), seg('seg-d', 'J12 movers')], deps(fresh));
    assert.equal(callsFor('J12 movers'), 1);
    assert.deepEqual(r.perSegment[1].excluded, { DUPLICATE_SEGMENT: 1 });
    assert.equal(r.batch?.items.length, 2, 'remaining volume 20 - 18 = 2');
    return `findLeads 1 · second entry ${JSON.stringify(r.perSegment[1].excluded)} · staged ${r.batch?.items.length}`;
  });

  await step('J13 a booking draft a live batch already carries is not staged again; a draft whose sender later declined is DISCARDED (and audited)', async () => {
    control.armOutbound('j13', 'robbie', '');
    declare('j13', 'seg-hvac');
    const bookingDeps = { bookingLink: 'https://cal.ronin.example/robbie/20min', senderIdentity: IDENTITY };
    replies.routeReply('j13', { replyId: 'w13', from: 'wes@warm13.example', subject: 'Re: hi', body: "Sounds good, let's talk.", receivedAt: iso(T0 - 3_600_000), touchId: null, providerEventId: 'gmail-w13' }, bookingDeps);
    const none = finder({});
    const onDay = (preparedFor: string) => job.runDailyOutboundJob({ tenantId: 'j13', preparedFor, timezone: BUSINESS_TZ, yourBusiness: 'Ronin', segments: [seg('seg-hvac', 'J13 nothing')] }, deps(none));
    const day1 = await onDay('2026-10-06');
    assert.deepEqual(day1.batch?.items.map((it) => it.kind), ['BOOKING_REPLY']);
    const day2 = await onDay('2026-10-07');
    assert.equal(day2.reason, 'NOTHING_ELIGIBLE', 'the only draft is already in the live day-1 batch');
    replies.routeReply('j13', { replyId: 'a13', from: 'ann@warm13.example', subject: 'Re: hi', body: 'Interested, tell me more.', receivedAt: iso(T0 - 1_800_000), touchId: null, providerEventId: 'gmail-a13' }, bookingDeps);
    replies.routeReply('j13', { replyId: 'a13b', from: 'ann@warm13.example', subject: 'Re: hi', body: 'Not interested after all, sorry.', receivedAt: iso(T0 - 900_000), touchId: null, providerEventId: 'gmail-a13b' }, bookingDeps);
    const day3 = await onDay('2026-10-08');
    assert.equal(day3.reason, 'NOTHING_ELIGIBLE');
    assert.equal(count("SELECT COUNT(*) AS n FROM ob_drafts WHERE tenant_id = 'j13' AND status = 'DISCARDED'"), 1);
    assert.equal(count("SELECT COUNT(*) AS n FROM ob_drafts WHERE tenant_id = 'j13' AND status = 'PENDING'"), 1, "wes's draft stays pending for when day 1 expires");
    assert.equal(ledgerRows('j13', 'outbound.draft.discarded').length, 1);
    return 'day 1 carries the draft · day 2 skips it · a declined draft is DISCARDED with a ledger row';
  });

  await step('J14 a business name carrying "\\r\\nBcc:" reaches neither the composed nor the frozen subject with a line break', async () => {
    control.armOutbound('j14', 'robbie', '');
    declare('j14', 'seg-hvac');
    const evil = new LeadRecord({ businessName: 'Evil Co\r\nBcc: list@spam.example', osmId: 'node/141', domain: 'evil.example', emails: ['a@evil.example'], patternEmails: [] });
    evil.stamp('businessName', 'OpenStreetMap (Overpass)', 'https://www.openstreetmap.org/node/141');
    deliverable('a@evil.example');
    const composed = job.defaultComposeDraft(evil, seg('seg-hvac', 'J14 evil'));
    assert.doesNotMatch(String(composed?.subject), /[\r\n]/);
    const r = await run('j14', [seg('seg-hvac', 'J14 evil')], deps(finder({ 'J14 evil': [evil] })));
    const it = r.batch!.items[0];
    assert.equal(it.subject, 'A question for Evil Co Bcc: list@spam.example');
    assert.doesNotMatch(it.body, /\r/);
    return `subject ${JSON.stringify(it.subject)}`;
  });

  await step('J15 a lead who said "not now" and two weeks later "let\'s talk" gets the booking reply staged: the most recent reply decides the hold', async () => {
    control.armOutbound('j15', 'robbie', '');
    declare('j15', 'seg-hvac');
    const bookingDeps = { bookingLink: 'https://cal.ronin.example/robbie/20min', senderIdentity: IDENTITY };
    const first = replies.routeReply('j15', { replyId: 'c1', from: 'cam@change.example', subject: 'Re: hi', body: 'Not right now, busy season.', receivedAt: iso(T0 - 14 * DAY), touchId: null, providerEventId: 'gmail-c1' }, bookingDeps);
    assert.equal(first.disposition, 'NOT_NOW');
    const second = replies.routeReply('j15', { replyId: 'c2', from: 'cam@change.example', subject: 'Re: hi', body: "Things calmed down. Let's talk, what times work?", receivedAt: iso(T0 - 3_600_000), touchId: null, providerEventId: 'gmail-c2' }, bookingDeps);
    assert.equal(second.action.kind, 'DRAFTED');
    const r = await run('j15', [seg('seg-hvac', 'J15 nothing')], deps(finder({})));
    assert.equal(r.reason, 'OK');
    assert.deepEqual(r.batch?.items.map((it) => `${it.kind}:${it.to}`), ['BOOKING_REPLY:cam@change.example']);
    assert.equal(count("SELECT COUNT(*) AS n FROM ob_drafts WHERE tenant_id = 'j15' AND status = 'DISCARDED'"), 0);
    return `NOT_NOW then INTERESTED → ${r.reason}, ${r.batch?.items[0]?.kind} staged, 0 drafts discarded`;
  });

  await step('J16 slice 3: each staged item carries fromAddress (its mailbox), a fresh 48-hex unsubscribe token and the footer link, all hashed; a drop keeps them', async () => {
    control.armOutbound('j16', 'robbie', '');
    declare('j16', 'seg-hvac');
    deliverable('owner@l1601.example', 'owner@l1602.example');
    const base = 'https://crm.ronin.example/api/unsubscribe?token=';
    const r = await run('j16', [seg('seg-hvac', 'J16 two')], deps(finder({ 'J16 two': [lead(1601, { observed: ['owner@l1601.example'] }), lead(1602, { observed: ['owner@l1602.example'] })] }), { unsubscribeBaseUrl: base }));
    assert.equal(r.reason, 'OK');
    const items = r.batch!.items;
    assert.equal(items.length, 2);
    for (const it of items) {
      assert.equal(it.fromAddress, MAILBOX.address);
      assert.match(String(it.unsubscribeToken), /^[0-9a-f]{48}$/);
      assert.ok(it.body.endsWith(`\n--\n${IDENTITY.fromName}\n${IDENTITY.postalAddress}\n${IDENTITY.unsubscribeLine} ${base}${it.unsubscribeToken}`), 'the footer ends with the item\'s own link');
    }
    assert.notEqual(items[0]!.unsubscribeToken, items[1]!.unsubscribeToken);
    const sealed = batches.sealedBatch(r.batch!);
    assert.equal(batches.outreachBatchManifestHash(r.batch!), r.batch!.manifestHash);
    assert.notEqual(batches.outreachBatchManifestHash({ ...sealed, items: [{ ...items[0]!, fromAddress: 'other@ronin.example' }, items[1]!] }), r.batch!.manifestHash, 'fromAddress is hashed');
    assert.notEqual(batches.outreachBatchManifestHash({ ...sealed, items: [{ ...items[0]!, unsubscribeToken: 'f'.repeat(48) }, items[1]!] }), r.batch!.manifestHash, 'the token is hashed');
    const kept = batches.dropBatchItem('j16', r.batch!.batchId, items[0]!.itemId, 'robbie');
    assert.deepEqual(kept.items[0], items[1], 'a drop re-freezes the kept item byte for byte (no second footer)');
    // A reply that quotes our footer, link line included, is still read as the person's own words.
    const quoted = replies.classifyReply({ replyId: 'q', from: 'a@b.example', subject: 'Re: A question', body: `Sounds good, Tuesday?\n\n--\n${IDENTITY.fromName}\n${IDENTITY.postalAddress}\n${IDENTITY.unsubscribeLine} ${base}${items[1]!.unsubscribeToken}`, receivedAt: iso(T0), touchId: null, providerEventId: 'q' }, IDENTITY);
    assert.equal(quoted.disposition, 'INTERESTED', 'the quoted unsubscribe link is footer, not an opt-out');
    return `2 items · from ${items[0]!.fromAddress} · tokens unique · footer link · hashed · drop keeps item 2 · quoted footer → ${quoted.disposition}`;
  });

  await step('J17 slice 3: verifierCap 2 with 4 deliverable leads → 2 verifier calls, 2 held VERIFIER_CAP_REACHED (never guessed)', async () => {
    control.armOutbound('j17', 'robbie', '');
    declare('j17', 'seg-hvac');
    const addrs = [1701, 1702, 1703, 1704].map((n) => `owner@l${n}.example`);
    deliverable(...addrs);
    const before = verifierCalls.length;
    const r = await run('j17', [seg('seg-hvac', 'J17 four')], deps(finder({ 'J17 four': [1701, 1702, 1703, 1704].map((n, k) => lead(n, { observed: [addrs[k]!] })) }), { verifierCap: 2 }));
    assert.equal(verifierCalls.length - before, 2, 'the verifier is paid twice, not four times');
    assert.equal(r.perSegment[0]!.excluded.VERIFIER_CAP_REACHED, 2);
    assert.equal(r.batch!.items.length, 2);
    assert.equal(r.batch!.totals.verifierChecks, 2);
    assert.equal(r.batch!.screenedOut.filter((h) => h.reason === 'VERIFIER_CAP_REACHED').length, 2);
    const zero = await run('j17z', [seg('seg-hvac', 'J17 four')], deps(finder({ 'J17 four': [] })));
    assert.equal(zero.reason, 'OUTBOUND_STOPPED', 'sanity: an unarmed tenant runs nothing');
    return `cap 2 → calls ${verifierCalls.length - before} · staged ${r.batch!.items.length} · VERIFIER_CAP_REACHED ${r.perSegment[0]!.excluded.VERIFIER_CAP_REACHED}`;
  });

  await step('J18 slice 3, CRM lane on: a booking reply under a Gmail-read reply is held out THREAD_NOT_FROM_CRM (draft discarded, audited); one under an ingested CRM reply is staged; the lane flag turns it on by default', async () => {
    const ds = await import('../../server/src/runtime/outbound/dispatch-store.js');
    const crmEvents = await import('../../server/src/runtime/outbound/crm-events.js');
    const ctx = { bookingLink: 'https://cal.ronin.example/robbie/20min', senderIdentity: IDENTITY };
    control.armOutbound('j18', 'robbie', '');
    declare('j18', 'seg-hvac');
    const gmail = replies.routeReply('j18', { replyId: 'warm-18', from: 'Gia <gia@warm18.example>', subject: 'Re: A question for Warm 18', body: "Sounds good, let's talk Thursday.", receivedAt: iso(T0 - 3_600_000), touchId: null, providerEventId: 'gmail-warm-18' }, ctx);
    assert.equal(gmail.action.kind, 'DRAFTED');
    ds.ensureCrmSync('j18');
    const ingested = crmEvents.ingestCrmEvents('j18', [{ seq: 1, event_id: 'reply:r-18', kind: 'reply', email: 'hal@warm18b.example', occurred_at: iso(T0 - 1_800_000),
      detail: { reply_id: 'r-18', from: 'Hal <hal@warm18b.example>', subject: 'Re: A question for Warm 18b', snippet: "Sounds good, let's talk next week." } }], ctx);
    assert.equal(ingested.applied, 1);
    deliverable('owner@l1801.example');
    const r = await run('j18', [seg('seg-hvac', 'J18 one')], deps(finder({ 'J18 one': [lead(1801, { observed: ['owner@l1801.example'] })] }), { requireCrmThread: true }));
    const b = r.batch!;
    assert.deepEqual(b.items.map((it) => `${it.kind}:${it.to}`), ['BOOKING_REPLY:hal@warm18b.example', 'FIRST_TOUCH:owner@l1801.example']);
    assert.equal(b.items[0]!.threadRef, 'r-18');
    assert.ok(b.items.filter((it) => it.kind === 'BOOKING_REPLY').every((it) => ds.crmReplyIngested('j18', it.threadRef)), 'every booking reply threads under a CRM reply');
    assert.deepEqual(b.screenedOut.filter((h) => h.reason === 'THREAD_NOT_FROM_CRM').map((h) => h.address), ['gia@warm18.example']);
    assert.equal(count("SELECT COUNT(*) AS n FROM ob_drafts WHERE tenant_id = 'j18' AND status = 'DISCARDED'"), 1);
    assert.ok(ledgerRows('j18', 'outbound.draft.discarded').some((p) => p.reason === 'THREAD_NOT_FROM_CRM'));
    // Default: on with the CRM dispatch lane (SOLOMON_OUTBOUND_DISPATCH=1), off without it (slice 2 unchanged, J08).
    control.armOutbound('j18e', 'robbie', '');
    declare('j18e', 'seg-hvac');
    replies.routeReply('j18e', { replyId: 'warm-18e', from: 'Ivy <ivy@warm18e.example>', subject: 'Re: A question', body: "Sounds good, let's talk Thursday.", receivedAt: iso(T0 - 3_600_000), touchId: null, providerEventId: 'gmail-warm-18e' }, ctx);
    deliverable('owner@l1802.example');
    const was = process.env.SOLOMON_OUTBOUND_DISPATCH;
    process.env.SOLOMON_OUTBOUND_DISPATCH = '1';
    let e: Awaited<ReturnType<typeof run>>;
    try { e = await run('j18e', [seg('seg-hvac', 'J18 two')], deps(finder({ 'J18 two': [lead(1802, { observed: ['owner@l1802.example'] })] }))); }
    finally { if (was === undefined) delete process.env.SOLOMON_OUTBOUND_DISPATCH; else process.env.SOLOMON_OUTBOUND_DISPATCH = was; }
    assert.deepEqual(e.batch!.items.map((it) => it.kind), ['FIRST_TOUCH']);
    assert.equal(e.batch!.screenedOut.filter((h) => h.reason === 'THREAD_NOT_FROM_CRM').length, 1);
    return `staged [BOOKING_REPLY r-18, FIRST_TOUCH] · Gmail-read reply held THREAD_NOT_FROM_CRM, draft discarded · lane flag on → held by default`;
  });

  await step('J19 slice 3: the footer the job drafts carries the exact CRM link as its own link: it passes the dispatch gate and the CRM checkSealed', async () => {
    const ds = await import('../../server/src/runtime/outbound/dispatch-store.js');
    control.armOutbound('j19', 'robbie', '');
    declare('j19', 'seg-hvac');
    deliverable('owner@l1901.example', 'owner@l1902.example');
    const r = await run('j19', [seg('seg-hvac', 'J19 two')], deps(finder({ 'J19 two': [lead(1901, { observed: ['owner@l1901.example'] }), lead(1902, { observed: ['owner@l1902.example'] })] }), { unsubscribeBaseUrl: FAKE_UNSUBSCRIBE_URL_PREFIX }));
    const items = r.batch!.items;
    assert.equal(items.length, 2);
    for (const it of items) {
      assert.equal(ds.itemNotDispatchableReason(it, IDENTITY, FAKE_UNSUBSCRIBE_URL_PREFIX), null, `${it.itemId} passes Solomon's gate`);
      assert.ok(it.body.includes(` ${FAKE_UNSUBSCRIBE_URL_PREFIX}${encodeURIComponent(it.unsubscribeToken!)}`), 'whitespace before the link');
    }
    const crm = fakeCheckSealed(batches.sealedBatch(r.batch!), MAILBOX.address, Math.floor(nowMs / 1000), FAKE_UNSUBSCRIBE_URL_PREFIX);
    assert.equal(crm.ok, true, crm.ok ? '' : (crm as { reason: string }).reason);
    // Built on another endpoint, the same drafts fail both, item by item.
    assert.equal(ds.itemNotDispatchableReason(items[0]!, IDENTITY, 'https://www.ronininc.org/api/unsubscribe?token='), 'UNSUB_LINK_MISMATCH');
    return `2 drafted items · Solomon gate null · CRM checkSealed ok · another endpoint → UNSUB_LINK_MISMATCH`;
  });

  await step('J20 slice 3: a CRM sender pause at run time (sendPausedUntil ahead) is pacing, not danger: the batch is staged and outbound stays ARMED; a tripped breaker still trips', async () => {
    control.armOutbound('j20', 'robbie', '');
    declare('j20', 'seg-hvac');
    deliverable('owner@l2001.example');
    const paused = { ...HEALTHY, sendPausedUntil: iso(T0 + 6 * 3_600_000) };
    const r = await run('j20', [seg('seg-hvac', 'J20 one')], deps(finder({ 'J20 one': [lead(2001, { observed: ['owner@l2001.example'] })] }), { crmDeliverability: paused }));
    assert.equal(r.reason, 'OK');
    assert.equal(r.batch!.items.length, 1);
    assert.equal(control.getOutboundControl('j20').state, 'ARMED', 'a pause never trips');
    control.armOutbound('j20b', 'robbie', '');
    declare('j20b', 'seg-hvac');
    const b = await run('j20b', [seg('seg-hvac', 'J20 one')], deps(finder({ 'J20 one': [] }), { crmDeliverability: { ...paused, breakerTripped: true } }));
    assert.equal(b.ran, false);
    assert.equal(control.getOutboundControl('j20b').state, 'TRIPPED', 'the breaker still trips');
    return `paused 6 h → staged ${r.batch!.items.length}, ARMED · breaker → ${control.getOutboundControl('j20b').state}`;
  });

  // ── H: scheduled-job registry ──────────────────────────────────────────────────────────────────
  await step('H01 due outbound.daily-stage + legacy.kind: handled 1, skippedUnregistered 1, completedCount 2', async () => {
    registry.__clearScheduledJobHandlersForTests();
    const hDeps = deps(finder({ 'H01 movers': [lead(101, { observed: ['a@l101.example'] })] }));
    job.registerOutboundJobs(hDeps);
    assert.throws(() => job.registerOutboundJobs(hDeps), /HANDLER_ALREADY_REGISTERED/);
    const outbound = scheduler.scheduleDeterministicJob({
      tenantId: 'h01', jobType: job.OUTBOUND_DAILY_JOB_TYPE, scheduleKey: 'h01-outbound-daily', timezone: 'America/Phoenix', runAt: '2026-10-06T12:45:00.000Z', dedupeKey: 'h01-outbound-daily',
      payload: { yourBusiness: 'Ronin, local marketing', segments: [seg('seg-hvac', 'H01 movers')] },
    });
    const legacy = scheduler.scheduleDeterministicJob({ tenantId: 'h01', jobType: 'legacy.kind', scheduleKey: 'h01-legacy', timezone: 'America/Phoenix', runAt: '2026-10-06T12:45:00.000Z', dedupeKey: 'h01-legacy' });
    const cycle = await registry.runScheduledHandlerCycle('2026-10-06T12:46:00.000Z');
    assert.deepEqual(cycle.handled, [outbound.id]);
    assert.deepEqual(cycle.skippedUnregistered, [legacy.id]);
    assert.equal(cycle.completedCount, 2);
    assert.deepEqual(cycle.failed, []);
    assert.equal(callsFor('H01 movers'), 0, 'h01 was never armed, so the handler stopped before finding');
    const statuses = scheduler.listScheduledJobs().filter((j) => j.tenantId === 'h01').map((j) => j.status);
    assert.deepEqual(statuses, ['COMPLETED', 'COMPLETED']);
    return `handled ${cycle.handled.length} · skippedUnregistered ${cycle.skippedUnregistered.length} · completed ${cycle.completedCount}`;
  });

  await step('H02 a throwing handler: failed 1, the cycle does not throw, and the recurring job is rescheduled (network spy 0)', async () => {
    registry.__clearScheduledJobHandlersForTests();
    registry.registerScheduledJobHandler(job.OUTBOUND_DAILY_JOB_TYPE, async () => { throw new Error('handler exploded'); });
    const recurring = scheduler.scheduleDeterministicJob({
      tenantId: 'h02', jobType: job.OUTBOUND_DAILY_JOB_TYPE, scheduleKey: 'h02-outbound-daily', timezone: 'America/Phoenix',
      runAt: '2026-10-06T12:45:00.000Z', nextRunAt: '2026-10-07T12:45:00.000Z', dedupeKey: 'h02-outbound-daily', payload: {},
    });
    const cycle = await registry.runScheduledHandlerCycle('2026-10-06T12:47:00.000Z');
    assert.deepEqual(cycle.failed, [{ jobId: recurring.id, error: 'handler exploded' }]);
    assert.deepEqual(cycle.handled, []);
    assert.equal(cycle.completedCount, 1);
    const after = scheduler.listScheduledJobs().find((j) => j.id === recurring.id)!;
    assert.equal(after.status, 'SCHEDULED');
    assert.equal(after.runAt, '2026-10-07T12:45:00.000Z');
    assert.equal(networkCalls, 0);
    return `failed ${cycle.failed.length} ("${cycle.failed[0]?.error}") · rescheduled to ${after.runAt} · network ${networkCalls}`;
  });


  await step('H03 the registered outbound job runs once per Phoenix day (next 05:45 after now), prepares the clock\'s day not job.runAt, and reads the CRM fresh each run', async () => {
    registry.__clearScheduledJobHandlersForTests();
    control.armOutbound('h03', 'robbie', '');
    declare('h03', 'seg-hvac');
    let crmReads = 0;
    let fresh = 0;
    const h3Finder: FindLeads = async (r) => {
      finderCalls.push(r.target);
      fresh += 1;
      const l = lead(3000 + fresh, { observed: [`day${fresh}@h3-${fresh}.example`] });
      deliverable(l.emails[0]);
      return { leads: [l], blocked: false, blockReason: '', acquisitionFailed: false, acquisitionFailureReason: '', coverageNotes: [] };
    };
    job.registerOutboundJobs({ findLeads: h3Finder, verifyEmail: verifier, mailboxes: [MAILBOX], senderIdentity: IDENTITY, readCrmDeliverability: async () => { crmReads += 1; return HEALTHY; } });
    // Scheduled a day late: runAt is 5 Oct, but the run on 6 Oct must prepare 6 Oct.
    const daily = scheduler.scheduleDeterministicJob({
      tenantId: 'h03', jobType: job.OUTBOUND_DAILY_JOB_TYPE, scheduleKey: 'h03-daily', timezone: 'America/Phoenix', runAt: '2026-10-05T12:45:00.000Z', nextRunAt: '2026-10-06T12:45:00.000Z', dedupeKey: 'h03-daily',
      payload: { yourBusiness: 'Ronin, local marketing', segments: [seg('seg-hvac', 'H03 roofers')] },
    });
    const ticks = ['2026-10-06T12:46:00.000Z', '2026-10-06T13:46:00.000Z', '2026-10-07T12:46:00.000Z', '2026-10-07T13:00:00.000Z', '2026-10-07T13:15:00.000Z', '2026-10-07T13:30:00.000Z'];
    const ran: boolean[] = [];
    try {
      for (const t of ticks) {
        nowMs = Date.parse(t);
        ran.push((await registry.runScheduledHandlerCycle(t)).handled.includes(daily.id));
      }
    } finally { nowMs = T0; }
    assert.deepEqual(ran, [true, false, true, false, false, false]);
    const after = scheduler.listScheduledJobs().find((j) => j.id === daily.id)!;
    assert.deepEqual([after.status, after.runAt], ['SCHEDULED', '2026-10-08T12:45:00.000Z']);
    assert.ok(batches.getLiveBatch('h03', '2026-10-06') && batches.getLiveBatch('h03', '2026-10-07'));
    assert.equal(batches.getLiveBatch('h03', '2026-10-05'), null);
    assert.equal(crmReads, 2);
    assert.equal(job.nextOutboundDailyRunAt('2026-10-06T12:44:59.000Z', BUSINESS_TZ), '2026-10-06T12:45:00.000Z');
    return `ran on ticks ${ran.map((x) => (x ? 1 : 0)).join('')} · next ${after.runAt} · batches for 6 and 7 Oct, none for 5 Oct · CRM read ${crmReads}×`;
  });

  await step('H04 the registered path treats a missing or failing CRM readout as null: the stop trips before any Lead Engine run', async () => {
    const once = async (tenant: string, readCrmDeliverability?: () => Promise<null | typeof HEALTHY>) => {
      registry.__clearScheduledJobHandlersForTests();
      job.registerOutboundJobs({ findLeads: finder({ 'H04 roofers': [lead(401, { observed: ['a@l401.example'] })] }), verifyEmail: verifier, mailboxes: [MAILBOX], senderIdentity: IDENTITY, ...(readCrmDeliverability ? { readCrmDeliverability } : {}) });
      control.armOutbound(tenant, 'robbie', '');
      declare(tenant, 'seg-hvac');
      const j = scheduler.scheduleDeterministicJob({ tenantId: tenant, jobType: job.OUTBOUND_DAILY_JOB_TYPE, scheduleKey: `${tenant}-once`, timezone: 'America/Phoenix', runAt: iso(T0), dedupeKey: `${tenant}-once`, payload: { yourBusiness: 'Ronin', segments: [seg('seg-hvac', 'H04 roofers')] } });
      const c = await registry.runScheduledHandlerCycle(iso(T0 + 60_000));
      assert.ok(c.handled.includes(j.id));
      return control.getOutboundControl(tenant);
    };
    const noGetter = await once('h04');
    const failing = await once('h04b', async () => { throw new Error('crm down'); });
    for (const c of [noGetter, failing]) {
      assert.equal(c.state, 'TRIPPED');
      assert.match(c.reason, /cannot see deliverability/);
    }
    assert.equal(callsFor('H04 roofers'), 0);
    return `no getter → ${noGetter.state} · failing getter → ${failing.state} · "${noGetter.reason}"`;
  });

  await step('H05 unregistered jobs complete before a registered handler runs; a handler failure is audited; a cadence-less recurring job is finished, not re-run every tick (network spy 0)', async () => {
    registry.__clearScheduledJobHandlersForTests();
    let legacyId = '';
    let legacyStatusDuringHandler = '';
    registry.registerScheduledJobHandler(job.OUTBOUND_DAILY_JOB_TYPE, async () => {
      legacyStatusDuringHandler = scheduler.listScheduledJobs().find((j) => j.id === legacyId)!.status;
      throw new Error('lead engine down');
    });
    legacyId = scheduler.scheduleDeterministicJob({ tenantId: 'h05', jobType: 'legacy.kind2', scheduleKey: 'h05-legacy', timezone: 'America/Phoenix', runAt: '2026-10-06T12:45:00.000Z', dedupeKey: 'h05-legacy' }).id;
    // runAt == nextRunAt: what every recurring job looks like after its second completion.
    const stale = scheduler.scheduleDeterministicJob({ tenantId: 'h05', jobType: job.OUTBOUND_DAILY_JOB_TYPE, scheduleKey: 'h05-daily', timezone: 'America/Phoenix', runAt: '2026-10-05T12:45:00.000Z', nextRunAt: '2026-10-05T12:45:00.000Z', dedupeKey: 'h05-daily', payload: {} });
    const c = await registry.runScheduledHandlerCycle('2026-10-06T12:50:00.000Z');
    assert.equal(legacyStatusDuringHandler, 'COMPLETED');
    assert.deepEqual(c.failed.map((f) => f.error.split(':')[0]), ['lead engine down', 'NO_CADENCE']);
    assert.equal(scheduler.listScheduledJobs().find((j) => j.id === stale.id)!.status, 'COMPLETED');
    const again = await registry.runScheduledHandlerCycle('2026-10-06T12:55:00.000Z');
    assert.equal(again.leased.some((j) => j.id === stale.id), false, 'no hot loop');
    assert.equal(ledgerRows('h05', 'scheduler.handler-failed').length, 1);
    assert.equal(ledgerRows('h05', 'scheduler.cadence-failed').length, 1);
    assert.equal(networkCalls, 0);
    return `legacy was ${legacyStatusDuringHandler} while the handler ran · failures audited · stale recurring job finished · network ${networkCalls}`;
  });

  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
