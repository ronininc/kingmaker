#!/usr/bin/env tsx
/**
 * OUTBOUND LEDGER (remake belt "autonomous except the send", slice 1, architecture §5.1, §5.4–§5.6)
 *
 *   B01–B13  frozen outreach batch: Send All approves the exact hash, needs a named human, an ARMED
 *            control, a complete CAN-SPAM identity, an unexpired STAGED batch and no ineligible recipient;
 *            approval writes APPROVED events and never SENT; Drop re-freezes under a new hash. Review rework:
 *            the clock is the only time (B09), the full cheap screen re-runs at approval (B10), Drop refuses
 *            tampered content (B11), no duplicate id/recipient and no CR/LF in headers (B12), one draft is
 *            approved once (B13).
 *   L01–L08  attribution ledger: segments ranked by revenue, rates carry numerator/denominator, provider
 *            events are idempotent, SENT needs a transport receipt, untouched money stays unattributed,
 *            BOUNCED needs a disposition (L07), only the touch's STAGED row attributes (L08).
 *   K01–K07  pre-declared tests: no declaring after results, minimum samples, first kill wins, immutable, and
 *            no volume below every minimum sample (K07).
 *   T01–T07  trailing stop: >3% over ≥20, ≥3 absolute bounces, ≥1 PROVIDER complaint (a complaint typed in a
 *            reply suppresses but never counts, T05), the CRM breaker; re-arm needs the trip reason read back
 *            and starts an empty window; stop-then-arm keeps the window (T07).
 *   R01–R19  reply router: new text only, unsubscribe beats interest, a link is never invented, 5.x.x hard
 *            bounces suppress while 4.x.x / 5.7.x never do, opt-outs work while STOPPED, no transport import;
 *            ARF reports suppress the complainer (R08), wider opt-out/complaint rules with guards (R09), no IP
 *            read as a DSN status and unreadable notices are not replies (R10), NOT_NOW's 30-day hold (R11).
 *            Review rework 2, every reviewer probe sentence a case: explicit-only complaints (R12), opt-outs
 *            need an email object (R13), our own subject is never read (R14), scheduling yeses and "why not
 *            now" (R15), the most recent reply decides a hold (R16), placeholder ARF recipients (R17), a
 *            multi-line postal footer (R18), "went to spam" from an interested lead (R19).
 *
 * Hermetic: SQLite under a temp dir, a pinned outbound clock, fetch replaced by a spy that must stay at 0.
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/outbound-ledger/run.ts
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrapMetaGovernanceStorage, createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-outbound-ledger-');
const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const outboundDir = join(root, 'server', 'src', 'runtime', 'outbound');

let networkCalls = 0;
globalThis.fetch = (async () => { networkCalls += 1; throw new Error('NETWORK_FORBIDDEN_IN_THIS_SUITE'); }) as typeof fetch;

const T0 = Date.parse('2026-10-06T12:45:00.000Z'); // Tue 6 Oct 2026, 05:45 in Phoenix
let nowMs = T0;
const at = (min: number): string => new Date(T0 + min * 60_000).toISOString();

// Slice 2: the business day is the tenant's configured zone (never a hard-coded default in server code);
// these fixtures configure Phoenix, so every expected instant below is unchanged.
const BUSINESS_TZ = 'America/Phoenix';
const IDENTITY = { fromName: 'Robbie at Ronin', postalAddress: '100 N Central Ave, Phoenix, AZ 85004', unsubscribeLine: 'Reply "unsubscribe" and I will not email you again.' };
const HEALTHY = { verifierConfigured: true, heldUnverified: 0, bounceRate: 0.01, breakerTripped: false, sendPausedUntil: null };

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON OUTBOUND LEDGER');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const store = await import('../../server/src/runtime/outbound/store.js');
  const control = await import('../../server/src/runtime/outbound/control.js');
  const suppression = await import('../../server/src/runtime/outbound/suppression.js');
  const batches = await import('../../server/src/runtime/outbound/outreach-batch.js');
  const ledger = await import('../../server/src/runtime/outbound/attribution-ledger.js');
  const kill = await import('../../server/src/runtime/outbound/kill-rules.js');
  const replies = await import('../../server/src/runtime/outbound/reply-router.js');
  const { getDb } = await import('../../server/src/storage/db.js');
  type OutreachItem = import('../../server/src/runtime/outbound/outreach-batch.js').OutreachItem;
  type ReplyDisposition = import('../../server/src/runtime/outbound/reply-router.js').ReplyDisposition;
  type InboundReply = import('../../server/src/runtime/outbound/reply-router.js').InboundReply;
  type ReplyAction = import('../../server/src/runtime/outbound/reply-router.js').ReplyAction;

  store.__setOutboundClock(() => new Date(nowMs));
  const NOW = (): string => new Date(nowMs).toISOString();

  const step = (name: string, fn: () => string): void => {
    try { harness.check(name, true, fn()); } catch (error) { harness.check(name, false, error instanceof Error ? error.message : String(error)); }
  };
  const throwsCode = (fn: () => unknown, code: string): void => assert.throws(fn, (e: unknown) => e instanceof Error && e.message.includes(code), `expected ${code}`);
  const count = (sql: string, ...args: string[]): number => Number((getDb().prepare(sql).get(...args) as { n: number }).n);
  const events = (tenant: string, kind: string): number => count('SELECT COUNT(*) AS n FROM ob_events WHERE tenant_id = ? AND kind = ?', tenant, kind);
  const suppressions = (tenant: string): number => count('SELECT COUNT(*) AS n FROM ob_suppressions WHERE tenant_id = ?', tenant);
  const ledgerRows = (tenant: string, kind: string): Array<Record<string, unknown>> =>
    (getDb().prepare('SELECT requestPayload FROM ledger WHERE tenantId = ? ORDER BY rowid ASC').all(tenant) as Array<{ requestPayload: string }>)
      .map((r) => JSON.parse(r.requestPayload) as Record<string, unknown>).filter((p) => p.kind === kind);
  /** A touch staged and sent through the CRM (a fixture; nothing is transmitted). */
  const sendTo = (tenant: string, touchId: string, address: string, minute: number, o: { segmentId?: string; bounced?: boolean } = {}): void => {
    ledger.appendOutboundEvent({ tenantId: tenant, kind: 'STAGED', touchId, source: 'local', occurredAt: at(minute), segmentId: o.segmentId ?? 'seg-x', campaignId: 'camp-x', address, contactKey: touchId });
    ledger.appendOutboundEvent({ tenantId: tenant, kind: 'SENT', touchId, source: 'crm', occurredAt: at(minute), providerEventId: `sent-${touchId}`, providerMessageId: `msg-${touchId}` });
    if (o.bounced) ledger.appendOutboundEvent({ tenantId: tenant, kind: 'BOUNCED', touchId, source: 'crm', occurredAt: at(minute), providerEventId: `bounce-${touchId}`, replyDisposition: 'BOUNCE_HARD' });
  };
  const approve = (tenant: string, b: { batchId: string; manifestHash: string }) => batches.approveOutreachBatch({ tenantId: tenant, batchId: b.batchId, expectedManifestHash: b.manifestHash, approvedBy: 'robbie' });
  const TOTALS = { leadEngineRunId: null, verifierChecks: 0, verifierCostMicros: 0, modelCalls: 0, expected: null, leadEngineRuns: 0 };
  const REPLY_DEPS = { bookingLink: 'https://cal.ronin.example/robbie/20min', senderIdentity: IDENTITY };

  // ── batch fixtures ─────────────────────────────────────────────────────────────────────────────
  const item = (tenant: string, n: number): OutreachItem => ({
    itemId: `${tenant}-it-${n}`, kind: 'FIRST_TOUCH', segmentId: 'seg-a', campaignId: 'camp-1', contactKey: `osm:node/${n}`,
    to: `owner${n}@biz${n}.example`, mailboxId: 'm1', plannedAt: at(195 + n * 3), subject: `A question for Biz ${n}`,
    body: `Hi Biz ${n} team,\n\nWould a short call next week be useful?`, inReplyToTouchId: null, evidence: ['businessName from OpenStreetMap (Overpass)'],
    receipt: { leadEngineRunId: 'outbound-2026-10-06-seg-a', verifierChecks: 1, verifierCostMicros: 2500, modelCalls: 0, expected: null },
  });
  const freeze = (tenant: string, n = 4, identity = IDENTITY, preparedFor = '2026-10-06') => batches.freezeOutreachBatch({ timezone: BUSINESS_TZ,
    tenantId: tenant, preparedFor, items: Array.from({ length: n }, (_, k) => item(tenant, k + 1)), screenedOut: [], senderIdentity: identity,
    totals: { leadEngineRunId: 'outbound-2026-10-06-seg-a', verifierChecks: n, verifierCostMicros: 2500 * n, modelCalls: 0, expected: null, leadEngineRuns: 1 },
  });
  const stage = (tenant: string, n = 4, identity = IDENTITY) => batches.stageOutreachBatch(freeze(tenant, n, identity));
  const arm = (tenant: string) => control.armOutbound(tenant, 'robbie', '');

  // ── B: batches ────────────────────────────────────────────────────────────────────────────────
  step('B01 4 items, 64-hex hash; approval itemCount 4, transmitted:false, excludes PURCHASE and SPEND_MONEY; 4 APPROVED events, 0 SENT', () => {
    arm('b01');
    const b = stage('b01');
    assert.match(b.manifestHash, /^[a-f0-9]{64}$/);
    assert.equal(b.status, 'STAGED');
    assert.ok(b.items.every((it) => it.body.endsWith(`\n\n--\n${IDENTITY.fromName}\n${IDENTITY.postalAddress}\n${IDENTITY.unsubscribeLine}`)), 'the freeze appends the CAN-SPAM footer');
    assert.equal(b.expiresAt, '2026-10-07T06:59:59.999Z', 'expires at the end of the day in Phoenix');
    const approval = batches.approveOutreachBatch({ tenantId: 'b01', batchId: b.batchId, expectedManifestHash: b.manifestHash, approvedBy: 'robbie' });
    assert.equal(approval.itemCount, 4);
    assert.equal(approval.transmitted, false);
    assert.equal(approval.authority, 'DISPATCH_EXACT_OUTREACH_BATCH');
    assert.ok(approval.excludedAuthority.includes('PURCHASE') && approval.excludedAuthority.includes('SPEND_MONEY'));
    assert.equal(events('b01', 'APPROVED'), 4);
    assert.equal(events('b01', 'STAGED'), 4);
    assert.equal(events('b01', 'SENT'), 0);
    assert.equal(batches.getLiveBatch('b01', '2026-10-06')?.status, 'APPROVED');
    return `hash ${b.manifestHash.slice(0, 12)}… · approved 4 · APPROVED=${events('b01', 'APPROVED')} SENT=${events('b01', 'SENT')}`;
  });

  step('B02 one changed byte gives BATCH_MANIFEST_MISMATCH (a stale hash, or tampered stored JSON)', () => {
    arm('b02');
    const b = stage('b02');
    const stale = batches.outreachBatchManifestHash({ ...b, items: b.items.map((it, k) => (k === 0 ? { ...it, body: `${it.body}.` } : it)) });
    throwsCode(() => batches.approveOutreachBatch({ tenantId: 'b02', batchId: b.batchId, expectedManifestHash: stale, approvedBy: 'robbie' }), 'BATCH_MANIFEST_MISMATCH');
    getDb().prepare("UPDATE ob_batches SET batch_json = replace(batch_json, 'Biz 2 team', 'Biz 2 tean') WHERE tenant_id = 'b02'").run();
    throwsCode(() => batches.approveOutreachBatch({ tenantId: 'b02', batchId: b.batchId, expectedManifestHash: b.manifestHash, approvedBy: 'robbie' }), 'BATCH_MANIFEST_MISMATCH');
    assert.equal(events('b02', 'APPROVED'), 0);
    return 'stale expected hash → mismatch · tampered stored body → mismatch · 0 APPROVED';
  });

  step('B03 an unnamed approver is refused', () => {
    arm('b03');
    const b = stage('b03');
    throwsCode(() => batches.approveOutreachBatch({ tenantId: 'b03', batchId: b.batchId, expectedManifestHash: b.manifestHash, approvedBy: '' }), 'BATCH_APPROVAL_REQUIRES_A_NAMED_HUMAN');
    throwsCode(() => batches.approveOutreachBatch({ tenantId: 'b03', batchId: b.batchId, expectedManifestHash: b.manifestHash, approvedBy: '   ' }), 'BATCH_APPROVAL_REQUIRES_A_NAMED_HUMAN');
    return "'' and '   ' both refused";
  });

  step('B04 STOPPED gives OUTBOUND_STOPPED; TRIPPED gives STOP_CONDITION_TRIPPED', () => {
    const stopped = stage('b04s'); // never armed: no control row reads as STOPPED
    assert.equal(control.getOutboundControl('b04s').state, 'STOPPED');
    throwsCode(() => batches.approveOutreachBatch({ tenantId: 'b04s', batchId: stopped.batchId, expectedManifestHash: stopped.manifestHash, approvedBy: 'robbie' }), 'OUTBOUND_STOPPED');
    arm('b04t');
    const tripped = stage('b04t');
    control.tripOutbound('b04t', 'test trip');
    throwsCode(() => batches.approveOutreachBatch({ tenantId: 'b04t', batchId: tripped.batchId, expectedManifestHash: tripped.manifestHash, approvedBy: 'robbie' }), 'STOP_CONDITION_TRIPPED');
    return 'no control row → OUTBOUND_STOPPED · tripped → STOP_CONDITION_TRIPPED';
  });

  step('B05 a recipient suppressed after staging gives BATCH_CONTAINS_INELIGIBLE (re-screened at approval)', () => {
    arm('b05');
    const b = stage('b05');
    suppression.recordSuppression({ tenantId: 'b05', key: b.items[1].to, reason: 'UNSUBSCRIBE', source: 'reply-router:gmail', evidenceRef: 'reply:late' });
    throwsCode(() => batches.approveOutreachBatch({ tenantId: 'b05', batchId: b.batchId, expectedManifestHash: b.manifestHash, approvedBy: 'robbie' }), 'BATCH_CONTAINS_INELIGIBLE');
    assert.equal(events('b05', 'APPROVED'), 0);
    return `${b.items[1].to} suppressed after staging → refused`;
  });

  step('B06 an empty postal address gives BLOCKED_COMPLIANCE, then COMPLIANCE_INCOMPLETE at approval', () => {
    arm('b06');
    const b = stage('b06', 4, { ...IDENTITY, postalAddress: '' });
    assert.equal(b.status, 'BLOCKED_COMPLIANCE');
    throwsCode(() => batches.approveOutreachBatch({ tenantId: 'b06', batchId: b.batchId, expectedManifestHash: b.manifestHash, approvedBy: 'robbie' }), 'COMPLIANCE_INCOMPLETE');
    assert.equal(events('b06', 'STAGED'), 0, 'a blocked batch stages no touches');
    return `status ${b.status} → COMPLIANCE_INCOMPLETE`;
  });

  step('B07 approving on the next day gives BATCH_EXPIRED (and the batch is marked EXPIRED)', () => {
    arm('b07');
    const b = stage('b07');
    // Approval reads only the outbound clock (a caller can no longer pass `now`), so the clock moves.
    const saved = nowMs;
    nowMs = Date.parse('2026-10-07T07:00:00.000Z');
    try {
      throwsCode(() => batches.approveOutreachBatch({ tenantId: 'b07', batchId: b.batchId, expectedManifestHash: b.manifestHash, approvedBy: 'robbie' }), 'BATCH_EXPIRED');
    } finally { nowMs = saved; }
    const status = String((getDb().prepare('SELECT status FROM ob_batches WHERE tenant_id = ? AND batch_id = ?').get('b07', b.batchId) as { status: string }).status);
    assert.equal(status, 'EXPIRED');
    return `00:00 Phoenix on 7 Oct → BATCH_EXPIRED · status ${status}`;
  });

  step('B08 dropBatchItem gives 3 items under a new hash, and the old batch is SUPERSEDED', () => {
    arm('b08');
    const b = stage('b08');
    throwsCode(() => batches.dropBatchItem('b08', b.batchId, b.items[1].itemId, ''), 'DROP_REQUIRES_A_NAMED_HUMAN');
    const next = batches.dropBatchItem('b08', b.batchId, b.items[1].itemId, 'robbie');
    assert.equal(next.items.length, 3);
    assert.notEqual(next.manifestHash, b.manifestHash);
    assert.ok(next.screenedOut.some((s) => s.reason === 'DROPPED_BY_OWNER' && s.address === b.items[1].to));
    const oldStatus = String((getDb().prepare('SELECT status FROM ob_batches WHERE tenant_id = ? AND batch_id = ?').get('b08', b.batchId) as { status: string }).status);
    assert.equal(oldStatus, 'SUPERSEDED');
    throwsCode(() => batches.approveOutreachBatch({ tenantId: 'b08', batchId: b.batchId, expectedManifestHash: b.manifestHash, approvedBy: 'robbie' }), 'BATCH_NOT_STAGED');
    const approval = batches.approveOutreachBatch({ tenantId: 'b08', batchId: next.batchId, expectedManifestHash: next.manifestHash, approvedBy: 'robbie' });
    assert.equal(approval.itemCount, 3);
    return `4 → ${next.items.length} items · ${b.manifestHash.slice(0, 8)} → ${next.manifestHash.slice(0, 8)} · old ${oldStatus} · new approved`;
  });


  // ── B09–B13: review rework (approval clock, full re-screen, drop on tampered content, duplicates, drafts)
  step('B09 Send All reads the outbound clock only: a caller-supplied earlier time cannot backdate it; refusals and the expiry are audited', () => {
    arm('b09');
    const b = stage('b09');
    const saved = nowMs;
    nowMs = Date.parse('2026-10-09T18:00:00.000Z'); // three days after the batch's day
    try {
      const backdated = { tenantId: 'b09', batchId: b.batchId, expectedManifestHash: b.manifestHash, approvedBy: 'robbie', now: '2026-10-06T15:00:00.000Z' } as unknown as Parameters<typeof batches.approveOutreachBatch>[0];
      throwsCode(() => batches.approveOutreachBatch(backdated), 'BATCH_EXPIRED');
    } finally { nowMs = saved; }
    throwsCode(() => batches.approveOutreachBatch({ tenantId: 'b09', batchId: 'obb_missing', expectedManifestHash: 'x', approvedBy: 'robbie' }), 'BATCH_NOT_FOUND');
    const refused = ledgerRows('b09', 'outbound.batch.approval-refused').map((r) => String(r.code));
    assert.deepEqual(refused, ['BATCH_EXPIRED', 'BATCH_NOT_FOUND']);
    assert.equal(ledgerRows('b09', 'outbound.batch.expired').length, 1);
    assert.equal(events('b09', 'APPROVED'), 0);
    return `backdated now ignored → BATCH_EXPIRED · refusals audited: ${refused.join(', ')} · expiry audited`;
  });

  step('B10 approval re-runs the full cheap screen: a later "not interested", "not now" or a send since staging refuses; a booking reply skips send-recency but not the holds', () => {
    // (a) "not interested" from a recipient after staging
    arm('b10a');
    const a = stage('b10a');
    ledger.appendOutboundEvent({ tenantId: 'b10a', kind: 'REPLIED', touchId: null, source: 'gmail', occurredAt: at(10), providerEventId: 'b10a-ni', replyDisposition: 'NOT_INTERESTED', address: a.items[0].to });
    throwsCode(() => approve('b10a', a), 'BATCH_CONTAINS_INELIGIBLE');
    // (b) a send to a recipient since staging (another campaign got there first)
    arm('b10b');
    const b = stage('b10b');
    sendTo('b10b', 'b10b-other', b.items[1].to, 11);
    throwsCode(() => approve('b10b', b), 'BATCH_CONTAINS_INELIGIBLE');
    // (c) a booking reply to someone we mailed this week is approvable (they wrote back) …
    arm('b10c');
    sendTo('b10c', 'b10c-t1', 'warm@whiskey.example', 2);
    replies.routeReply('b10c', { replyId: 'b10c-r', from: 'warm@whiskey.example', subject: 'Re: A question for Whiskey Co', body: 'Sounds good, Thursday?', receivedAt: at(5), touchId: null, providerEventId: 'b10c-r' }, REPLY_DEPS);
    const draftC = replies.listPendingReplyDrafts('b10c')[0];
    const c = batches.stageOutreachBatch(batches.freezeOutreachBatch({ timezone: BUSINESS_TZ, tenantId: 'b10c', preparedFor: '2026-10-06', items: [{ ...draftC, mailboxId: 'm1', plannedAt: at(200) }], screenedOut: [], senderIdentity: IDENTITY, totals: TOTALS }));
    assert.equal(approve('b10c', c).itemCount, 1);
    // (d) … but not after a "not now" from that same person.
    arm('b10d');
    sendTo('b10d', 'b10d-t1', 'warm@whiskey.example', 2);
    replies.routeReply('b10d', { replyId: 'b10d-r', from: 'warm@whiskey.example', subject: 'Re: hi', body: 'Sounds good, Thursday?', receivedAt: at(5), touchId: null, providerEventId: 'b10d-r' }, REPLY_DEPS);
    const draftD = replies.listPendingReplyDrafts('b10d')[0];
    const d = batches.stageOutreachBatch(batches.freezeOutreachBatch({ timezone: BUSINESS_TZ, tenantId: 'b10d', preparedFor: '2026-10-06', items: [{ ...draftD, mailboxId: 'm1', plannedAt: at(200) }], screenedOut: [], senderIdentity: IDENTITY, totals: TOTALS }));
    replies.routeReply('b10d', { replyId: 'b10d-r2', from: 'warm@whiskey.example', subject: 'Re: hi', body: 'Actually, not right now.', receivedAt: at(6), touchId: null, providerEventId: 'b10d-r2' }, REPLY_DEPS);
    throwsCode(() => approve('b10d', d), 'BATCH_CONTAINS_INELIGIBLE');
    return 'later NOT_INTERESTED → refused · send since staging → refused · booking reply after a send → approved · booking reply after NOT_NOW → refused';
  });

  step('B11 dropBatchItem on tampered stored content gives BATCH_MANIFEST_MISMATCH and supersedes nothing', () => {
    arm('b11');
    const b = stage('b11', 3);
    getDb().prepare("UPDATE ob_batches SET batch_json = replace(batch_json, 'owner2@biz2.example', 'unverified@guess.example') WHERE tenant_id = 'b11'").run();
    throwsCode(() => batches.dropBatchItem('b11', b.batchId, b.items[2].itemId, 'robbie'), 'BATCH_MANIFEST_MISMATCH');
    const rows = getDb().prepare('SELECT status FROM ob_batches WHERE tenant_id = ?').all('b11') as Array<{ status: string }>;
    assert.deepEqual(rows.map((r) => r.status), ['STAGED']);
    return 'tampered recipient → drop refused; still 1 batch, STAGED';
  });

  step('B12 the freeze refuses a duplicate item id or recipient, and strips CR/LF and control characters from subject, recipient and body', () => {
    const one = item('b12', 1);
    throwsCode(() => batches.freezeOutreachBatch({ timezone: BUSINESS_TZ, tenantId: 'b12', preparedFor: '2026-10-06', items: [one, { ...item('b12', 2), itemId: one.itemId }], screenedOut: [], senderIdentity: IDENTITY, totals: TOTALS }), 'DUPLICATE_ITEM_ID');
    throwsCode(() => batches.freezeOutreachBatch({ timezone: BUSINESS_TZ, tenantId: 'b12', preparedFor: '2026-10-06', items: [one, { ...item('b12', 2), to: ` ${one.to.toUpperCase()} ` }], screenedOut: [], senderIdentity: IDENTITY, totals: TOTALS }), 'DUPLICATE_RECIPIENT');
    const evil = { ...item('b12', 3), subject: 'A question for Evil Co\r\nBcc: list@spam.example', to: ' Owner@Evil.example\r\n', body: 'Hi\r\nthere\u0000\r\n' };
    const frozen = batches.freezeOutreachBatch({ timezone: BUSINESS_TZ, tenantId: 'b12', preparedFor: '2026-10-06', items: [evil], screenedOut: [], senderIdentity: { ...IDENTITY, fromName: 'Robbie\r\nBcc: x@y.example' }, totals: TOTALS });
    const it = frozen.items[0];
    assert.equal(it.subject, 'A question for Evil Co Bcc: list@spam.example');
    assert.equal(it.to, 'owner@evil.example');
    assert.doesNotMatch(it.body, /[\r\u0000]/);
    assert.ok(it.body.startsWith('Hi\nthere'));
    assert.doesNotMatch(frozen.senderIdentity.fromName, /[\r\n]/);
    return `DUPLICATE_ITEM_ID · DUPLICATE_RECIPIENT · subject ${JSON.stringify(it.subject)} · to ${it.to}`;
  });

  step('B13 one booking draft is approved once: a second live batch carrying it is refused (queued elsewhere), and after that batch expires, DRAFT_ALREADY_BATCHED', () => {
    arm('b13');
    replies.routeReply('b13', { replyId: 'b13-r', from: 'wes@warm.example', subject: 'Re: hi', body: "Sounds good, let's talk.", receivedAt: at(5), touchId: null, providerEventId: 'b13-r' }, REPLY_DEPS);
    const draft = replies.listPendingReplyDrafts('b13')[0];
    const freezeDay = (day: string) => batches.stageOutreachBatch(batches.freezeOutreachBatch({ timezone: BUSINESS_TZ, tenantId: 'b13', preparedFor: day, items: [{ ...draft, mailboxId: 'm1', plannedAt: null }], screenedOut: [], senderIdentity: IDENTITY, totals: TOTALS }));
    const day1 = freezeDay('2026-10-06');
    approve('b13', day1);
    const day2 = freezeDay('2026-10-07'); // built by hand: the daily job itself skips a draft a live batch carries (J13)
    throwsCode(() => approve('b13', day2), 'BATCH_CONTAINS_INELIGIBLE');
    const saved = nowMs;
    nowMs = Date.parse('2026-10-07T12:00:00.000Z'); // day 1 has expired, day 2 is still live
    try {
      throwsCode(() => approve('b13', day2), 'DRAFT_ALREADY_BATCHED');
    } finally { nowMs = saved; }
    assert.equal(String((getDb().prepare('SELECT status FROM ob_batches WHERE tenant_id = ? AND batch_id = ?').get('b13', day2.batchId) as { status: string }).status), 'STAGED');
    assert.equal(count("SELECT COUNT(*) AS n FROM ob_events WHERE tenant_id = 'b13' AND kind = 'APPROVED' AND address = 'wes@warm.example'"), 1);
    return 'day-1 approved · day-2 refused while day 1 is live, then DRAFT_ALREADY_BATCHED · 1 APPROVED event for the address';
  });

  // ── touch fixtures for L / K / T / R ─────────────────────────────────────────────────────────────
  let seq = 0;
  const touch = (tenant: string, seg: string, camp: string, o: { delivered?: boolean; bounced?: boolean; replied?: ReplyDisposition; meeting?: boolean; won?: boolean; paidCents?: number; minute?: number; address?: string } = {}): string => {
    seq += 1;
    const touchId = `${tenant}-t${seq}`;
    const when = at(o.minute ?? 1);
    ledger.appendOutboundEvent({ tenantId: tenant, kind: 'STAGED', touchId, source: 'local', occurredAt: when, segmentId: seg, campaignId: camp, address: o.address ?? `p${seq}@lead${seq}.example`, contactKey: `c${seq}` });
    ledger.appendOutboundEvent({ tenantId: tenant, kind: 'SENT', touchId, source: 'crm', occurredAt: when, providerEventId: `sent-${touchId}`, providerMessageId: `msg-${touchId}`, mailboxId: 'm1' });
    const ev = (kind: Parameters<typeof ledger.appendOutboundEvent>[0]['kind'], extra: Partial<Parameters<typeof ledger.appendOutboundEvent>[0]> = {}) =>
      ledger.appendOutboundEvent({ tenantId: tenant, kind, touchId, source: 'crm', occurredAt: when, providerEventId: `${kind}-${touchId}`, ...extra });
    if (o.delivered) ev('DELIVERED');
    if (o.bounced) ev('BOUNCED', { replyDisposition: 'BOUNCE_HARD' });
    if (o.replied) ev('REPLIED', { source: 'gmail', replyDisposition: o.replied });
    if (o.meeting) ev('MEETING_BOOKED');
    if (o.won) ev('DEAL_WON');
    if (o.paidCents) ev('PAID', { revenueCents: o.paidCents, currency: 'USD' });
    return touchId;
  };

  // ── L: attribution ─────────────────────────────────────────────────────────────────────────────
  const LT = 'ledger';
  // A: 10 sent, 9 delivered, 1 hard bounce, 2 replies, 1 meeting, 1 won deal paying 150000.
  touch(LT, 'seg-a', 'camp-1', { delivered: true, replied: 'INTERESTED', meeting: true, won: true, paidCents: 150000 });
  touch(LT, 'seg-a', 'camp-1', { delivered: true, replied: 'QUESTION' });
  for (let k = 0; k < 7; k += 1) touch(LT, 'seg-a', 'camp-1', { delivered: true });
  touch(LT, 'seg-a', 'camp-1', { bounced: true });
  // B: 10 sent, 10 delivered, 4 replies, 2 meetings, no money.
  touch(LT, 'seg-b', 'camp-1', { delivered: true, replied: 'INTERESTED', meeting: true });
  touch(LT, 'seg-b', 'camp-1', { delivered: true, replied: 'INTERESTED', meeting: true });
  touch(LT, 'seg-b', 'camp-1', { delivered: true, replied: 'REFERRAL' });
  touch(LT, 'seg-b', 'camp-1', { delivered: true, replied: 'NOT_INTERESTED' });
  for (let k = 0; k < 6; k += 1) touch(LT, 'seg-b', 'camp-1', { delivered: true });

  step('L01 A (10 sent, 9 delivered, 1 bounced, 2 replied, 1 meeting, 1 won, 150000 paid) ranks above B (10/10, 4 replied, 2 meetings, 0 paid)', () => {
    const f = ledger.funnelBySegment(LT);
    const a = f.get('seg-a')!;
    const b = f.get('seg-b')!;
    assert.deepEqual([a.sent, a.delivered, a.bounced, a.replied, a.meetingsBooked, a.dealsWon, a.revenueCents], [10, 9, 1, 2, 1, 1, 150000]);
    assert.deepEqual([b.sent, b.delivered, b.replied, b.meetingsBooked, b.revenueCents], [10, 10, 4, 2, 0]);
    const ranked = ledger.rankSegmentsByRevenue(f);
    assert.deepEqual(ranked.map((r) => r.segmentId), ['seg-a', 'seg-b']);
    return `rank ${ranked.map((r) => `${r.segmentId} $${r.revenueCents / 100} ${r.meetingsBooked}mtg`).join(' > ')}`;
  });

  step('L02 A replyRate is 2/9 (numerator and denominator, never a bare percentage)', () => {
    const a = ledger.rankSegmentsByRevenue(ledger.funnelBySegment(LT)).find((r) => r.segmentId === 'seg-a')!;
    assert.equal(a.replyRate.numerator, 2);
    assert.equal(a.replyRate.denominator, 9);
    assert.equal(a.revenuePerSend.numerator, 150000);
    assert.equal(a.revenuePerSend.denominator, 10);
    assert.equal(ledger.rate(1, 0).value, null, 'a zero denominator has no value');
    return `replyRate ${a.replyRate.numerator}/${a.replyRate.denominator} · revenuePerSend ${a.revenuePerSend.numerator}/${a.revenuePerSend.denominator}`;
  });

  step('L03 a duplicate providerEventId gives duplicate:true and leaves 1 row', () => {
    const first = ledger.appendOutboundEvent({ tenantId: LT, kind: 'DELIVERED', touchId: `${LT}-t1`, source: 'crm', occurredAt: at(5), providerEventId: 'dup-1' });
    const again = ledger.appendOutboundEvent({ tenantId: LT, kind: 'DELIVERED', touchId: `${LT}-t1`, source: 'crm', occurredAt: at(6), providerEventId: 'dup-1' });
    assert.equal(first.duplicate, false);
    assert.equal(again.duplicate, true);
    assert.equal(again.eventId, first.eventId);
    assert.equal(count("SELECT COUNT(*) AS n FROM ob_events WHERE tenant_id = ? AND provider_event_id = 'dup-1'", LT), 1);
    return `duplicate=${again.duplicate} rows=1`;
  });

  step('L04 SENT without a transport receipt throws (no providerMessageId, or a "local" source)', () => {
    throwsCode(() => ledger.appendOutboundEvent({ tenantId: LT, kind: 'SENT', touchId: `${LT}-t1`, source: 'crm', occurredAt: at(7), providerEventId: 'no-receipt' }), 'SENT_REQUIRES_TRANSPORT_RECEIPT');
    throwsCode(() => ledger.appendOutboundEvent({ tenantId: LT, kind: 'SENT', touchId: `${LT}-t1`, source: 'local', occurredAt: at(7), providerMessageId: 'inferred' }), 'SENT_REQUIRES_TRANSPORT_RECEIPT');
    throwsCode(() => ledger.appendOutboundEvent({ tenantId: LT, kind: 'PAID', touchId: null, source: 'crm', occurredAt: at(7), providerEventId: 'p-frac', revenueCents: 10.5, currency: 'USD' }), 'INVALID_REVENUE_CENTS');
    return 'SENT_REQUIRES_TRANSPORT_RECEIPT ×2 · fractional cents refused';
  });

  step('L05 a PAID of 50000 with no touch: unattributed 50000, segment revenue unchanged', () => {
    ledger.appendOutboundEvent({ tenantId: LT, kind: 'PAID', touchId: null, source: 'crm', occurredAt: at(8), providerEventId: 'pay-orphan', revenueCents: 50000, currency: 'USD', segmentId: 'seg-b' });
    assert.equal(ledger.unattributedRevenueCents(LT), 50000);
    const f = ledger.funnelBySegment(LT);
    assert.equal(f.get('seg-a')!.revenueCents, 150000);
    assert.equal(f.get('seg-b')!.revenueCents, 0, 'a segment named on a touchless event is not attribution');
    return `unattributed ${ledger.unattributedRevenueCents(LT)} · A ${f.get('seg-a')!.revenueCents} · B ${f.get('seg-b')!.revenueCents}`;
  });

  step('L06 no outbound module source contains DELETE (append-only)', () => {
    const files = readdirSync(outboundDir).filter((f) => f.endsWith('.ts'));
    const offenders = files.filter((f) => /\bDELETE\b/.test(readFileSync(join(outboundDir, f), 'utf8')));
    assert.ok(files.includes('attribution-ledger.ts'));
    assert.deepEqual(offenders, []);
    return `${files.length} files scanned, 0 with DELETE`;
  });


  step('L07 BOUNCED requires a disposition (BOUNCE_HARD or BOUNCE_TEMPORARY): an unclassified bounce cannot slip past the funnel and the stop', () => {
    throwsCode(() => ledger.appendOutboundEvent({ tenantId: LT, kind: 'BOUNCED', touchId: `${LT}-t2`, source: 'crm', occurredAt: at(9), providerEventId: 'bounce-nodisp' }), 'BOUNCED_REQUIRES_DISPOSITION');
    throwsCode(() => ledger.appendOutboundEvent({ tenantId: LT, kind: 'BOUNCED', touchId: `${LT}-t2`, source: 'crm', occurredAt: at(9), providerEventId: 'bounce-wrongdisp', replyDisposition: 'NOT_INTERESTED' }), 'BOUNCED_REQUIRES_DISPOSITION');
    const ok = ledger.appendOutboundEvent({ tenantId: LT, kind: 'BOUNCED', touchId: `${LT}-t2`, source: 'crm', occurredAt: at(9), providerEventId: 'bounce-temp', replyDisposition: 'BOUNCE_TEMPORARY' });
    assert.equal(ok.duplicate, false);
    assert.equal(ledger.funnelBySegment(LT).get('seg-a')!.bounced, 1, 'a temporary bounce is recorded but never counted as hard');
    return 'no disposition → refused · wrong disposition → refused · BOUNCE_TEMPORARY accepted, hard count still 1';
  });

  step('L08 a touch\'s STAGED row is the only source of its segment: a SENT or PAID naming a segment cannot attribute itself', () => {
    ledger.appendOutboundEvent({ tenantId: LT, kind: 'STAGED', touchId: 'obd_booking-1', source: 'local', occurredAt: at(10), address: 'w@warm.example' });
    ledger.appendOutboundEvent({ tenantId: LT, kind: 'SENT', touchId: 'obd_booking-1', source: 'crm', occurredAt: at(11), providerEventId: 'sent-bk1', providerMessageId: 'msg-bk1', segmentId: 'seg-a', campaignId: 'camp-1' });
    ledger.appendOutboundEvent({ tenantId: LT, kind: 'PAID', touchId: 'crm-unknown-touch', source: 'crm', occurredAt: at(12), providerEventId: 'pay-unknown', revenueCents: 99900, currency: 'usd', segmentId: 'seg-a', campaignId: 'camp-1' });
    const a = ledger.funnelBySegment(LT).get('seg-a')!;
    assert.equal(a.sent, 10, 'the booking reply touch does not become a seg-a send');
    assert.equal(a.revenueCents, 150000, 'money on an unknown touch does not become seg-a revenue');
    assert.equal(ledger.unattributedRevenueCents(LT), 50000 + 99900);
    const stored = getDb().prepare("SELECT segment_id FROM ob_events WHERE tenant_id = ? AND provider_event_id IN ('sent-bk1', 'pay-unknown')").all(LT) as Array<{ segment_id: string | null }>;
    assert.ok(stored.every((r) => r.segment_id === null));
    return `seg-a sent ${a.sent}, revenue ${a.revenueCents} · unattributed ${ledger.unattributedRevenueCents(LT)}`;
  });

  // ── K: pre-declared tests ──────────────────────────────────────────────────────────────────────
  const RULES = [
    { metric: 'bounceRate' as const, op: '>' as const, threshold: 0.03, minSample: 20 },
    { metric: 'positiveReplyRate' as const, op: '<' as const, threshold: 0.02, minSample: 40 },
  ];
  const DECL = { tenantId: 'kill', segmentId: 'seg-k', campaignId: 'camp-k', hypothesis: 'Phoenix HVAC owners reply positively above 2%', testVolume: 40, rules: RULES, declaredBy: 'robbie' };
  const funnel = (over: Partial<ReturnType<typeof ledger.emptyFunnel>>) => ({ ...ledger.emptyFunnel(), ...over });

  step('K01 declaring after a SENT for (segment, campaign) gives DECLARATION_AFTER_RESULTS', () => {
    touch('kill', 'seg-k1', 'camp-k', { delivered: true });
    throwsCode(() => kill.declareSegmentTest({ ...DECL, segmentId: 'seg-k1' }), 'DECLARATION_AFTER_RESULTS');
    return 'one SENT already in seg-k1/camp-k → refused';
  });

  const decl = kill.declareSegmentTest(DECL);

  step('K02 10 sent: INSUFFICIENT_SAMPLE, needed 20', () => {
    assert.match(decl.declarationHash, /^[a-f0-9]{64}$/);
    assert.equal(kill.getSegmentTest('kill', 'seg-k', 'camp-k')?.status, 'ACTIVE');
    const v = kill.evaluateKillRules(decl, funnel({ sent: 10, delivered: 10 }));
    assert.deepEqual(v, { verdict: 'INSUFFICIENT_SAMPLE', sent: 10, needed: 20 });
    return JSON.stringify(v);
  });

  step('K03 20 sent, 1 bounce: KILL on bounceRate 1/20', () => {
    const v = kill.evaluateKillRules(decl, funnel({ sent: 20, delivered: 19, bounced: 1 }));
    assert.equal(v.verdict, 'KILL');
    if (v.verdict !== 'KILL') throw new Error('not a kill');
    assert.equal(v.rule.metric, 'bounceRate');
    assert.deepEqual([v.observed.numerator, v.observed.denominator], [1, 20]);
    return `KILL ${v.rule.metric} ${v.observed.numerator}/${v.observed.denominator} > ${v.rule.threshold}`;
  });

  step('K04 40 delivered, 0 positive: KILL on positiveReplyRate 0/40', () => {
    const v = kill.evaluateKillRules(decl, funnel({ sent: 40, delivered: 40 }));
    assert.equal(v.verdict, 'KILL');
    if (v.verdict !== 'KILL') throw new Error('not a kill');
    assert.equal(v.rule.metric, 'positiveReplyRate');
    assert.deepEqual([v.observed.numerator, v.observed.denominator], [0, 40]);
    return `KILL ${v.rule.metric} ${v.observed.numerator}/${v.observed.denominator} < ${v.rule.threshold}`;
  });

  step('K05 40 sent, 2 positive: VOLUME_REACHED', () => {
    const v = kill.evaluateKillRules(decl, funnel({ sent: 40, delivered: 40, positiveReplies: 2 }));
    assert.deepEqual(v, { verdict: 'VOLUME_REACHED' });
    const mid = kill.evaluateKillRules(decl, funnel({ sent: 25, delivered: 25 }));
    assert.deepEqual(mid, { verdict: 'CONTINUE', remaining: 15 });
    return `${v.verdict} · at 25 sent: ${mid.verdict} remaining ${'remaining' in mid ? mid.remaining : '?'}`;
  });

  step('K06 redeclaring gives DECLARATION_IMMUTABLE (and the other declaration guards hold)', () => {
    throwsCode(() => kill.declareSegmentTest({ ...DECL, testVolume: 400 }), 'DECLARATION_IMMUTABLE');
    throwsCode(() => kill.declareSegmentTest({ ...DECL, segmentId: 'seg-k2', declaredBy: ' ' }), 'DECLARATION_REQUIRES_A_NAMED_HUMAN');
    throwsCode(() => kill.declareSegmentTest({ ...DECL, segmentId: 'seg-k2', testVolume: 501 }), 'TEST_VOLUME_OUT_OF_RANGE');
    throwsCode(() => kill.declareSegmentTest({ ...DECL, segmentId: 'seg-k2', rules: [] }), 'NO_KILL_RULES');
    assert.equal(kill.getSegmentTest('kill', 'seg-k', 'camp-k')?.testVolume, 40);
    return 'IMMUTABLE · NAMED_HUMAN · VOLUME 1..500 · NO_KILL_RULES';
  });


  step('K07 a test volume below every rule\'s minimum sample is refused (TEST_VOLUME_BELOW_MIN_SAMPLE): it could never kill', () => {
    throwsCode(() => kill.declareSegmentTest({ ...DECL, segmentId: 'seg-k3', testVolume: 10 }), 'TEST_VOLUME_BELOW_MIN_SAMPLE');
    const okDecl = kill.declareSegmentTest({ ...DECL, segmentId: 'seg-k3', testVolume: 20 });
    assert.equal(okDecl.testVolume, 20);
    return 'volume 10 < minSample 20 → refused · volume 20 → declared';
  });

  // ── T: trailing stop ───────────────────────────────────────────────────────────────────────────
  const window = (sent: number, bounced: number, complained = 0) => Array.from({ length: sent }, (_, k) => ({ bounced: k < bounced, complained: k < complained }));

  step('T01 24/50 trips, and the reason contains 24/50', () => {
    const v = kill.evaluateStopConditions(window(50, 24));
    assert.equal(v.tripped, true);
    assert.match(String(v.reason), /24\/50/);
    return String(v.reason);
  });

  step('T02 1/50 does not trip', () => {
    const v = kill.evaluateStopConditions(window(50, 1));
    assert.equal(v.tripped, false);
    return `tripped=${v.tripped} bounce ${v.bounce.numerator}/${v.bounce.denominator}`;
  });

  step('T03 3/10 trips (absolute, below the 20-send sample)', () => {
    const v = kill.evaluateStopConditions(window(10, 3));
    assert.equal(v.tripped, true);
    return String(v.reason);
  });

  step('T04 1/15 does not trip', () => {
    const v = kill.evaluateStopConditions(window(15, 1));
    assert.equal(v.tripped, false);
    return `tripped=${v.tripped}`;
  });

  step('T05 1 provider complaint trips; a complaint typed in a reply suppresses that address but never counts or trips', () => {
    const v = kill.evaluateStopConditions(window(5, 0, 1));
    assert.equal(v.tripped, true);
    assert.equal(v.complaints, 1);
    // Design decision (review rework 2): only a provider report (COMPLAINED) counts toward the stop.
    const TT = 'typed';
    arm(TT);
    sendTo(TT, 'typed-t1', 'irate@typed.example', 1);
    const typed = replies.routeReply(TT, { replyId: 'tc1', from: 'irate@typed.example', subject: 'Re: hi', body: 'This is spam.', receivedAt: at(2), touchId: null, providerEventId: 'tc1' }, REPLY_DEPS);
    assert.deepEqual(typed, { disposition: 'COMPLAINT', action: { kind: 'AUTO_SUPPRESSED', reason: 'COMPLAINT' } });
    assert.equal(count("SELECT COUNT(*) AS n FROM ob_events WHERE tenant_id = 'typed' AND kind = 'REPLIED' AND reply_disposition = 'COMPLAINT'"), 1);
    assert.deepEqual(kill.loadStopWindow(TT, null), [{ bounced: false, complained: false }]);
    assert.equal(kill.checkAndTripOutbound(TT).tripped, false);
    // A typed complaint from an unreadable sender goes to the owner and still does not trip.
    const unreadable = replies.routeReply(TT, { replyId: 'tc2', from: 'not an address', subject: 'Re: hi', body: 'This is spam.', receivedAt: at(3), touchId: null, providerEventId: 'tc2' }, REPLY_DEPS);
    assert.equal(unreadable.action.kind, 'OWNER_REVIEW');
    assert.equal(control.getOutboundControl(TT).state, 'ARMED');
    // The provider's report about the same send does count, and trips.
    const arf = 'Feedback-Type: abuse\nUser-Agent: test\nVersion: 1\nOriginal-Rcpt-To: irate@typed.example\n';
    replies.routeReply(TT, { replyId: 'tc3', from: 'fbl@provider.example', subject: 'Abuse report', body: arf, receivedAt: at(4), touchId: null, providerEventId: 'tc3' }, REPLY_DEPS);
    assert.deepEqual(kill.loadStopWindow(TT, null), [{ bounced: false, complained: true }]);
    assert.equal(kill.checkAndTripOutbound(TT).tripped, true);
    return `${String(v.reason)} · typed "This is spam." → suppressed, window complained=false, ARMED · ARF → complained=true, TRIPPED`;
  });

  step('T06 the CRM breaker (48%) trips; re-arm with a wrong readback throws; the right one gives ARMED with an empty window', () => {
    arm('trip');
    for (let k = 0; k < 5; k += 1) touch('trip', 'seg-t', 'camp-t', { delivered: true, minute: 2 });
    nowMs = T0 + 10 * 60_000;
    const v = kill.checkAndTripOutbound('trip', { verifierConfigured: true, heldUnverified: null, bounceRate: 0.48, breakerTripped: true, sendPausedUntil: null });
    assert.equal(v.tripped, true);
    const c = control.getOutboundControl('trip');
    assert.equal(c.state, 'TRIPPED');
    assert.match(c.reason, /bounce breaker is tripped \(bounce rate 48%\)/);
    assert.equal(control.stopOutbound('trip', 'robbie').state, 'TRIPPED', 'stop cannot launder a trip into a plain STOPPED');
    throwsCode(() => control.armOutbound('trip', 'robbie', 'ok whatever'), 'ARM_READBACK_MISMATCH');
    throwsCode(() => control.armOutbound('trip', '', c.reason), 'ARM_REQUIRES_A_NAMED_HUMAN');
    nowMs = T0 + 20 * 60_000;
    const armed = control.armOutbound('trip', 'robbie', c.reason);
    assert.equal(armed.state, 'ARMED');
    assert.equal(armed.armedAt, NOW());
    const after = kill.checkAndTripOutbound('trip', HEALTHY);
    assert.equal(after.tripped, false);
    assert.equal(after.bounce.denominator, 0);
    return `tripped: "${c.reason}" · re-armed by readback · window ${after.bounce.numerator}/${after.bounce.denominator}`;
  });


  step('T07 stop-then-arm keeps the stop window (2 hard bounces stay counted); only a TRIPPED → ARMED readback starts a fresh one', () => {
    const TW = 'window';
    nowMs = T0 + 21 * 60_000;
    const first = control.armOutbound(TW, 'robbie', '');
    assert.equal(first.armedAt, NOW(), 'the first arm opens the window');
    for (let k = 0; k < 5; k += 1) sendTo(TW, `${TW}-t${k}`, `w${k}@window${k}.example`, 22, { bounced: k < 2 });
    nowMs = T0 + 23 * 60_000;
    assert.deepEqual([kill.checkAndTripOutbound(TW).bounce.numerator, kill.checkAndTripOutbound(TW).bounce.denominator], [2, 5]);
    control.stopOutbound(TW, 'someone');
    const rearmed = control.armOutbound(TW, 'someone', '');
    assert.equal(rearmed.armedAt, first.armedAt, 'STOPPED → ARMED keeps armedAt');
    const kept = kill.checkAndTripOutbound(TW);
    assert.deepEqual([kept.bounce.numerator, kept.bounce.denominator, kept.tripped], [2, 5, false]);
    sendTo(TW, `${TW}-t5`, 'w5@window5.example', 24, { bounced: true });
    nowMs = T0 + 24 * 60_000;
    assert.equal(kill.checkAndTripOutbound(TW).tripped, true, 'the third hard bounce trips: the earlier two were never laundered away');
    const reason = control.getOutboundControl(TW).reason;
    nowMs = T0 + 25 * 60_000;
    const fresh = control.armOutbound(TW, 'robbie', reason);
    assert.equal(fresh.armedAt, NOW());
    assert.equal(kill.checkAndTripOutbound(TW).bounce.denominator, 0);
    return `stop+arm window 2/5 kept · third bounce trips · readback re-arm → window 0`;
  });

  // ── R: replies ─────────────────────────────────────────────────────────────────────────────────
  const reply = (id: string, from: string, body: string, over: Partial<InboundReply> = {}): InboundReply =>
    ({ replyId: id, from, subject: 'Re: A question for Biz', body, receivedAt: at(30), touchId: null, providerEventId: `gmail-${id}`, ...over });
  const deps = { bookingLink: 'https://cal.ronin.example/robbie/20min', senderIdentity: IDENTITY };
  const DSN_HARD = 'This is the mail system.\n\nFinal-Recipient: rfc822; gone@deadco.example\nAction: failed\nStatus: 5.1.1\nDiagnostic-Code: smtp; 550 5.1.1 The email account that you tried to reach does not exist.';

  step('R01 8 replies from distinct senders: 4 suppression rows, 1 BOOKING_REPLY draft, 1 OWNER_REVIEW, 7 REPLIED, 1 BOUNCED', () => {
    const RT = 'reply';
    const fixtures: InboundReply[] = [
      reply('r1', 'Ann <ann@alpha.example>', 'Please unsubscribe me.'),
      reply('r2', 'ben@bravo.example', 'Remove me from your list.'),
      reply('r3', 'Cara <cara@charlie.example>', 'Interested, but take me off your list for now.'),
      reply('r4', 'dan@delta.example', "Yes, I'm interested. Does Thursday work?"),
      reply('r5', 'eve@echo.example', 'I am out of the office until Monday 12 October.', { subject: 'Automatic reply: A question for Biz' }),
      reply('r6', 'fay@foxtrot.example', 'Not interested, thanks.'),
      reply('r7', 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>', DSN_HARD, { subject: 'Delivery Status Notification (Failure)' }),
      reply('r8', 'gus@golf.example', 'How much does it cost per month?'),
    ];
    const routed = fixtures.map((r) => replies.routeReply(RT, r, deps));
    const dispositions = routed.map((r) => r.disposition);
    assert.deepEqual(dispositions, ['UNSUBSCRIBE', 'UNSUBSCRIBE', 'UNSUBSCRIBE', 'INTERESTED', 'OUT_OF_OFFICE', 'NOT_INTERESTED', 'BOUNCE_HARD', 'QUESTION']);
    const kinds = routed.map((r) => r.action.kind);
    assert.equal(suppressions(RT), 4);
    assert.equal(count("SELECT COUNT(*) AS n FROM ob_drafts WHERE tenant_id = ? AND status = 'PENDING'", RT), 1);
    assert.equal(replies.listPendingReplyDrafts(RT)[0]?.kind, 'BOOKING_REPLY');
    assert.equal(kinds.filter((k) => k === 'OWNER_REVIEW').length, 1);
    assert.equal(events(RT, 'REPLIED'), 7);
    assert.equal(events(RT, 'BOUNCED'), 1);
    assert.ok(suppression.loadEligibilityContext(RT, NOW()).suppressed.get('gone@deadco.example') === 'BOUNCE_HARD');
    // Routing the same provider event again changes nothing.
    replies.routeReply(RT, fixtures[3], deps);
    assert.equal(count('SELECT COUNT(*) AS n FROM ob_drafts WHERE tenant_id = ?', RT), 1);
    return `${dispositions.join(',')} · actions ${kinds.join(',')}`;
  });

  step('R02 interested with bookingLink:null goes to OWNER_REVIEW (a link is never invented)', () => {
    const r = replies.routeReply('reply2', reply('r2-1', 'hal@hotel.example', 'Sounds great, tell me more.'), { ...deps, bookingLink: null });
    assert.equal(r.disposition, 'INTERESTED');
    assert.equal(r.action.kind, 'OWNER_REVIEW');
    assert.match((r.action as Extract<ReplyAction, { kind: 'OWNER_REVIEW' }>).note, /no booking link configured/);
    assert.equal(count('SELECT COUNT(*) AS n FROM ob_drafts WHERE tenant_id = ?', 'reply2'), 0);
    return `${r.disposition} → ${r.action.kind}`;
  });

  step('R03 an unsubscribe while outbound is STOPPED still suppresses', () => {
    control.stopOutbound('reply3', 'robbie', 'owner stand-down');
    assert.equal(control.getOutboundControl('reply3').state, 'STOPPED');
    const r = replies.routeReply('reply3', reply('r3-1', 'ivy@india.example', 'Stop emailing me.'), deps);
    assert.deepEqual(r.action, { kind: 'AUTO_SUPPRESSED', reason: 'UNSUBSCRIBE' });
    assert.equal(suppressions('reply3'), 1);
    assert.equal(control.getOutboundControl('reply3').state, 'STOPPED');
    return `${r.disposition} → ${r.action.kind} while STOPPED`;
  });

  step('R04 runtime/outbound/* and its whole static import closure reach none of gmail-send-transport, ronin-crm-mcp, comms-send-gate, nor any socket module; no outbound file calls fetch( (network spy 0)', () => {
    const files = [...readdirSync(outboundDir).filter((f) => f.endsWith('.ts')).map((f) => join(outboundDir, f)), join(root, 'server', 'src', 'runtime', 'control-plane', 'scheduled-job-handlers.ts')];
    // Direct: no import line names a forbidden module and no file calls fetch(.
    const forbidden = /gmail-send-transport|ronin-crm-mcp|comms-send-gate|['"](?:node:)?(?:http|https|http2|net|tls|dns|dgram)['"]|\bfetch\s*\(/;
    const offenders = files.filter((f) => readFileSync(f, 'utf8').split('\n').some((line) => /^\s*(import|export)\b|import\(|require\(|fetch\s*\(/.test(line) && forbidden.test(line)));
    assert.deepEqual(offenders, []);
    // Transitive (slice 2 rework): every module reachable through static value imports (import type is erased).
    // The one dynamic import is the Lead Engine find seam (daily-job's defaultFindLeads), loaded only by a run.
    const STATIC = /(?:^|\n)[ \t]*(import|export)[ \t]+(type[ \t]+)?(?:[^'";]*?[ \t\n]from[ \t]+)?['"]([^'"\n]+)['"]/g;
    const parent = new Map<string, string | null>(files.map((f) => [f, null]));
    const queue = [...files];
    const external = new Map<string, string>();
    const dynamic: string[] = [];
    while (queue.length) {
      const file = queue.shift()!;
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(STATIC)) {
        if (m[2]) continue;
        const spec = m[3]!;
        if (!spec.startsWith('.')) { if (!external.has(spec)) external.set(spec, file); continue; }
        const base = resolve(dirname(file), spec);
        const target = [base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), `${base}.ts`, join(base, 'index.ts')].find((c) => existsSync(c));
        if (target && !parent.has(target)) { parent.set(target, file); queue.push(target); }
      }
      for (const m of text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) dynamic.push(`${file.slice(root.length + 1)} -> ${m[1]}`);
    }
    const chain = (f: string): string => { const out: string[] = []; for (let c: string | null | undefined = f; c; c = parent.get(c)) out.unshift(c.slice(root.length + 1)); return out.join(' -> '); };
    const badFiles = [...parent.keys()].filter((f) => /gmail-send-transport|comms-send-gate|ronin-crm-mcp/.test(f)).map(chain);
    const badSockets = [...external].filter(([spec]) => /^(?:node:)?(?:http|https|http2|net|tls|dns|dgram)$/.test(spec)).map(([spec, from]) => `${chain(from)} -> ${spec}`);
    assert.deepEqual([...badFiles, ...badSockets], []);
    assert.deepEqual(dynamic, ['server/src/runtime/outbound/daily-job.ts -> ../../apps/leadengine/pipeline.js']);
    assert.equal(networkCalls, 0);
    return `${files.length} files clean; closure ${parent.size} modules, externals ${[...external.keys()].sort().join(' ')} · network calls ${networkCalls}`;
  });

  step('R05 "sounds good, Tuesday?" above a quoted footer that says "unsubscribe" is INTERESTED with 0 suppressions', () => {
    const quoted = `sounds good, Tuesday?\n\n> Hi Biz team,\n> Would a short call next week be useful?\n> --\n> ${IDENTITY.fromName}\n> ${IDENTITY.unsubscribeLine}`;
    const onWrote = `Sounds good, Tuesday?\n\nOn Tue, Oct 6, 2026 at 9:00 AM Robbie at Ronin <robbie@ronin.example> wrote:\nHi Biz team,\n${IDENTITY.unsubscribeLine}`;
    const a = replies.routeReply('reply5', reply('r5-1', 'jo@juliet.example', quoted), deps);
    const b = replies.routeReply('reply5', reply('r5-2', 'kit@kilo.example', onWrote), deps);
    assert.equal(a.disposition, 'INTERESTED');
    assert.equal(b.disposition, 'INTERESTED');
    assert.equal(suppressions('reply5'), 0);
    assert.equal(replies.newTextOnly(quoted, IDENTITY), 'sounds good, Tuesday?');
    // Our unquoted footer block is stripped too; but a person's own "Unsubscribe" never is, even when the
    // configured unsubscribe line is that same single word (stripping it would silently drop an opt-out).
    const unquotedFooter = `sounds good\n\n--\n${IDENTITY.fromName}\n${IDENTITY.postalAddress}\n${IDENTITY.unsubscribeLine}`;
    assert.equal(replies.newTextOnly(unquotedFooter, IDENTITY), 'sounds good');
    const shortLine = { ...IDENTITY, unsubscribeLine: 'Unsubscribe' };
    assert.equal(replies.newTextOnly('Unsubscribe', shortLine), 'Unsubscribe');
    assert.equal(replies.classifyReply(reply('r5-3', 'lu@lima.example', 'Unsubscribe'), shortLine).disposition, 'UNSUBSCRIBE');
    return `quoted → ${a.disposition}, "On … wrote:" → ${b.disposition}, suppressions 0 · a typed "Unsubscribe" survives a one-word footer`;
  });

  step('R06 4.2.2 and 5.7.1 DSNs: 2 BOUNCED (temporary) events, 0 suppressions, stop bounce count 0', () => {
    const RT = 'reply6';
    arm(RT);
    nowMs = T0 + 30 * 60_000;
    const t1 = touch(RT, 'seg-r', 'camp-r', { minute: 35, address: 'full@mailbox.example' });
    const t2 = touch(RT, 'seg-r', 'camp-r', { minute: 36, address: 'policy@strict.example' });
    const daemon = 'MAILER-DAEMON@mx.provider.example';
    const r1 = replies.routeReply(RT, reply('r6-1', daemon, 'Final-Recipient: rfc822; full@mailbox.example\nStatus: 4.2.2\nDiagnostic-Code: smtp; 452 4.2.2 Mailbox full', { touchId: t1 }), deps);
    const r2 = replies.routeReply(RT, reply('r6-2', daemon, 'Final-Recipient: rfc822; policy@strict.example\nStatus: 5.7.1\nDiagnostic-Code: smtp; 550 5.7.1 Message rejected by policy', { touchId: t2 }), deps);
    assert.deepEqual([r1.disposition, r2.disposition], ['BOUNCE_TEMPORARY', 'BOUNCE_TEMPORARY']);
    assert.equal(count("SELECT COUNT(*) AS n FROM ob_events WHERE tenant_id = ? AND kind = 'BOUNCED' AND reply_disposition = 'BOUNCE_TEMPORARY'", RT), 2);
    assert.equal(suppressions(RT), 0);
    const stop = kill.checkAndTripOutbound(RT);
    assert.equal(stop.bounce.numerator, 0);
    assert.equal(stop.bounce.denominator, 2);
    assert.equal(stop.tripped, false);
    return `4.2.2 + 5.7.1 → BOUNCE_TEMPORARY ×2 · suppressions 0 · stop ${stop.bounce.numerator}/${stop.bounce.denominator}`;
  });

  step('R07 phone apostrophes, bare STOP and "remove … from your list" opt out; a negated interest is a decline, never a booking draft', () => {
    const RT = 'reply7';
    const cases: Array<[string, string]> = [
      ['Please don’t email me again.', 'UNSUBSCRIBE'],
      ['STOP', 'UNSUBSCRIBE'],
      ['Remove this address from your list please', 'UNSUBSCRIBE'],
      ['We’re all set, thanks.', 'NOT_INTERESTED'],
      ['Not really interested, thanks.', 'NOT_INTERESTED'],
      ['We are no longer interested.', 'NOT_INTERESTED'],
      ["Not sure if we'd be interested, but tell me more", 'INTERESTED'],
      ['Sounds good, can we stop by your office Tuesday?', 'INTERESTED'],
    ];
    const got = cases.map(([body], idx) => replies.routeReply(RT, reply(`r7-${idx}`, `p${idx}@papa${idx}.example`, body), deps).disposition);
    assert.deepEqual(got, cases.map(([, want]) => want));
    assert.equal(suppressions(RT), 3);
    assert.equal(count("SELECT COUNT(*) AS n FROM ob_drafts WHERE tenant_id = ?", RT), 2);
    return `${cases.length} replies classified as declared · suppressions 3 · booking drafts 2 (only the two real yeses)`;
  });


  const ARF = (to: string | null, opts: { embeddedTo?: string; type?: string } = {}) => [
    'This is an email abuse report for an email message received from IP 1.2.3.4.',
    '',
    `Feedback-Type: ${opts.type ?? 'abuse'}`,
    'User-Agent: AOL SComp',
    'Version: 0.1',
    ...(to ? [`Original-Rcpt-To: ${to}`] : []),
    'Arrival-Date: Mon, 5 Oct 2026',
    '',
    'From: robbie@ronin.example',
    ...(opts.embeddedTo ? [`To: ${opts.embeddedTo}`] : []),
    'Subject: A question for Biz',
  ].join('\n');
  const fbl = (id: string, body: string): InboundReply => ({ replyId: id, from: 'AOL Feedback Loop <scomp@aol.example>', subject: 'Email Feedback Report for IP 1.2.3.4', body, receivedAt: at(40), touchId: null, providerEventId: `arf-${id}` });

  step('R08 an ARF spam report suppresses the complainer (Original-Rcpt-To, else the embedded To), never the provider mailbox, and links the provider complaint to its send so the stop trips', () => {
    nowMs = T0 + 30 * 60_000;
    arm('arf');
    sendTo('arf', 'arf-t1', 'victim@aol.example', 32);
    const r = replies.routeReply('arf', fbl('a1', ARF('victim@aol.example', { embeddedTo: 'victim@aol.example' })), deps);
    assert.deepEqual(r, { disposition: 'COMPLAINT', action: { kind: 'AUTO_SUPPRESSED', reason: 'COMPLAINT' } });
    const keys = (getDb().prepare('SELECT key FROM ob_suppressions WHERE tenant_id = ?').all('arf') as Array<{ key: string }>).map((x) => x.key);
    assert.deepEqual(keys, ['victim@aol.example'], 'the feedback-loop mailbox is never suppressed');
    assert.equal(count("SELECT COUNT(*) AS n FROM ob_events WHERE tenant_id = 'arf' AND kind = 'COMPLAINED' AND touch_id = 'arf-t1'"), 1);
    assert.equal(events('arf', 'REPLIED'), 0, 'a provider report is not a reply');
    assert.deepEqual(kill.loadStopWindow('arf', null), [{ bounced: false, complained: true }]);
    assert.equal(kill.checkAndTripOutbound('arf').tripped, true);
    // No Original-Rcpt-To: the embedded original To: is the complainer (an address this tenant mailed;
    // since review rework 2 a recipient we never staged or sent to is treated as unmatched, see R17).
    sendTo('arf2', 'arf2-t1', 'victim2@aol.example', 33);
    const embedded = replies.routeReply('arf2', fbl('a2', ARF(null, { embeddedTo: 'Vic <victim2@aol.example>' })), deps);
    assert.equal(embedded.action.kind, 'AUTO_SUPPRESSED');
    assert.ok(suppression.loadEligibilityContext('arf2', NOW()).suppressed.has('victim2@aol.example'));
    // Redacted report (no recipient at all): nobody is suppressed, outbound trips; the same report again does not re-trip after a re-arm.
    arm('arf3');
    const redacted = replies.routeReply('arf3', fbl('a3', ARF(null)), deps);
    assert.equal(redacted.action.kind, 'OWNER_REVIEW');
    assert.equal(suppressions('arf3'), 0);
    const tripped = control.getOutboundControl('arf3');
    assert.equal(tripped.state, 'TRIPPED');
    control.armOutbound('arf3', 'robbie', tripped.reason);
    replies.routeReply('arf3', fbl('a3', ARF(null)), deps);
    assert.equal(control.getOutboundControl('arf3').state, 'ARMED');
    // A "not-spam" report is the opposite of a complaint.
    const notSpam = replies.routeReply('arf4', fbl('a4', ARF('fan@aol.example', { type: 'not-spam' })), deps);
    assert.equal(notSpam.disposition, 'NEEDS_OWNER');
    assert.equal(suppressions('arf4'), 0);
    assert.equal(count("SELECT COUNT(*) AS n FROM ob_events WHERE tenant_id = 'arf4'"), 0);
    return `complainer suppressed (not scomp@) · COMPLAINED on arf-t1 · provider complaint trips the stop · embedded To used · no recipient → trip once · not-spam → owner`;
  });

  step('R09 more opt-outs are caught (subject-only "unsubscribe", unsubscribed, don\'t send, quit emailing, no longer wish to receive, please stop) and a bare "spam" is a complaint; the false-positive guards hold', () => {
    const cases: Array<[string, string, string]> = [
      ['', 'unsubscribe', 'UNSUBSCRIBE'],
      ['I have unsubscribed, please confirm.', 'Re: hi', 'UNSUBSCRIBE'],
      ["Don't send me any more emails.", 'Re: hi', 'UNSUBSCRIBE'],
      ['Please quit emailing me.', 'Re: hi', 'UNSUBSCRIBE'],
      ['No longer wish to receive these.', 'Re: hi', 'UNSUBSCRIBE'],
      ['Please stop.', 'Re: hi', 'UNSUBSCRIBE'],
      ['Spam.', 'Re: hi', 'COMPLAINT'],
      ['Reported as spam.', 'Re: hi', 'COMPLAINT'],
      ['It went to my spam folder, but yes, interested!', 'Re: hi', 'INTERESTED'],
      ['Sounds good, Tuesday works.', 'Re: A question for Spam Musubi Shack', 'INTERESTED'],
      ["Don't send the contract yet, let's talk Tuesday.", 'Re: hi', 'INTERESTED'],
      ['Sounds good, can we stop by your office Tuesday?', 'Re: hi', 'INTERESTED'],
      ["I wouldn't say we're interested.", 'Re: hi', 'NOT_INTERESTED'],
    ];
    const got = cases.map(([body, subject]) => replies.classifyReply(reply('r9', 'x@xray.example', body, { subject }), IDENTITY).disposition);
    assert.deepEqual(got, cases.map(([, , want]) => want));
    const routed = replies.routeReply('reply9', reply('r9-1', 'list@yankee.example', '', { subject: 'unsubscribe' }), deps);
    assert.deepEqual(routed.action, { kind: 'AUTO_SUPPRESSED', reason: 'UNSUBSCRIBE' });
    return `${cases.length} cases as declared · an empty-body "unsubscribe" subject suppresses`;
  });

  step('R10 a DSN fallback never reads an IP as a status ("[mx. 5.9.120.44]"), and an unreadable delivery notice is owner review with no REPLIED or BOUNCED row', () => {
    const DT = 'dsn';
    const delay = 'Delivery incomplete\n\nThere was a temporary problem delivering your message to slow@yankee.example.\n\nThe response was:\n421 4.7.0 Try again later [mx.yankee.example. 5.9.120.44: timed out]';
    const r1 = replies.routeReply(DT, reply('d1', 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>', `Final-Recipient: rfc822; slow@yankee.example\n${delay}`, { subject: 'Delivery Status Notification (Delay)' }), deps);
    assert.deepEqual([r1.disposition, r1.action.kind], ['BOUNCE_TEMPORARY', 'RECORDED_NO_SUPPRESS']);
    assert.equal(suppressions(DT), 0);
    const r2 = replies.routeReply(DT, reply('d2', 'MAILER-DAEMON@mx.provider.example', 'Your message could not be delivered.', { subject: 'Undeliverable' }), deps);
    assert.deepEqual([r2.disposition, r2.action.kind], ['NEEDS_OWNER', 'OWNER_REVIEW']);
    assert.equal(events(DT, 'REPLIED'), 0, 'an unreadable notice never inflates the reply rate');
    assert.equal(events(DT, 'BOUNCED'), 1);
    assert.equal(ledgerRows(DT, 'outbound.reply.owner-review').length, 1);
    return 'Gmail delay → BOUNCE_TEMPORARY (4.7.0), 0 suppressions · unreadable notice → owner review, REPLIED 0, ledger 1';
  });

  step('R11 "not right now" is NOT_NOW: SNOOZED 30 days and held from first touches for 30 days; "not interested" is held a year', () => {
    const NT = 'notnow';
    const nn = replies.routeReply(NT, reply('n1', 'nn@november.example', 'Not right now, maybe later.'), deps);
    assert.equal(nn.disposition, 'NOT_NOW');
    assert.deepEqual(nn.action, { kind: 'SNOOZED', until: new Date(nowMs + 30 * 86_400_000).toISOString() });
    replies.routeReply(NT, reply('n2', 'ni@november.example', 'Not interested, thanks.'), deps);
    const heldAt = (days: number) => suppression.loadEligibilityContext(NT, new Date(Date.parse(at(30)) + days * 86_400_000).toISOString()).recentlyContacted;
    assert.deepEqual([heldAt(29).has('nn@november.example'), heldAt(31).has('nn@november.example')], [true, false]);
    assert.deepEqual([heldAt(31).has('ni@november.example'), heldAt(364).has('ni@november.example'), heldAt(366).has('ni@november.example')], [true, true, false]);
    assert.equal(ledger.REPLY_DISPOSITIONS.includes('NOT_NOW'), true);
    return 'NOT_NOW held 29 d yes / 31 d no · NOT_INTERESTED held 364 d yes / 366 d no';
  });


  // ── R12–R19: review rework 2 (every probe sentence is a case) ─────────────────────────────────
  const classify = (body: string, subject = 'Re: A question for Biz Co', sentSubject?: string) =>
    replies.classifyReply({ replyId: 'p', from: 'x@probe.example', subject, body, receivedAt: at(30), touchId: null, providerEventId: 'p' }, IDENTITY, { sentSubject: sentSubject ?? null }).disposition;
  const table = (cases: Array<[string, string, string?, string?]>): string => {
    const got = cases.map(([body, , subject, sent]) => classify(body, subject, sent));
    const bad = cases.map(([body, want], k) => (got[k] === want ? null : `${JSON.stringify(body)} → ${got[k]} (want ${want})`)).filter(Boolean);
    assert.deepEqual(bad, []);
    return `${cases.length} cases as declared`;
  };

  step('R12 a complaint is read from typed text only in explicit forms; spam-folder talk, "not spam", a provider\'s filter, a product called Spam and "report this to my manager" are not complaints', () => table([
    ["Your email went to spam, glad I found it. Let's talk.", 'INTERESTED'],
    ['I almost deleted this as spam, but tell me more.', 'INTERESTED'],
    ['I thought this was spam at first, but sounds interesting.', 'INTERESTED'],
    ["Not spam! Yes, let's talk.", 'INTERESTED'],
    ['Found this in spam. Interested.', 'INTERESTED'],
    ['Gmail flagged you as spam lol. What times work?', 'INTERESTED'],
    ['We sell Spam musubi. Tell me more.', 'INTERESTED'],
    ["Sorry, this was in my spam folder. Sounds good, let's talk.", 'INTERESTED'],
    ['Check your spam folder, I replied yesterday. Interested!', 'INTERESTED'],
    ["I don't think this is spam, tell me more.", 'INTERESTED'],
    ["I'll report this to my manager and get back to you.", 'NEEDS_OWNER'],
    ['Spam.', 'COMPLAINT'],
    ['Reported as spam.', 'COMPLAINT'],
    ['This is spam.', 'COMPLAINT'],
    ["That's spam, stop.", 'COMPLAINT'],
    ["We've reported you as spam.", 'COMPLAINT'],
    ['I marked your email as spam.', 'COMPLAINT'],
    ['Reporting this to the FTC.', 'COMPLAINT'],
  ]));

  step('R13 an opt-out needs an email object: "don\'t send me the proposal", "unsubscribed from Yelp ads", "take it from the email", "remove the contact for Bob", texts and flyers are not opt-outs; the real ones still are', () => table([
    ["Please don't send me the proposal until Friday, but yes let's talk.", 'INTERESTED'],
    ["Don't send any paperwork yet, let's talk first.", 'INTERESTED'],
    ["Don't send the contract yet, my partner needs to look. Sounds good though.", 'INTERESTED'],
    ['We just unsubscribed from Yelp ads and are looking for an alternative. Tell me more.', 'INTERESTED'],
    ["I'll take it from the email you sent and loop in Dan. Interested.", 'INTERESTED'],
    ['Can you remove the contact for Bob? He retired. I am the new owner and interested.', 'INTERESTED'],
    ["Stop sending me texts, email is better. Let's talk.", 'INTERESTED'],
    ['Please stop by our booth at the expo, we are interested.', 'INTERESTED'],
    ['Quit mailing us flyers, but email is fine. Interested.', 'INTERESTED'],
    ['Feel free to stop by the shop Tuesday, happy to chat.', 'INTERESTED'],
    ["Please don't send us further messages.", 'UNSUBSCRIBE'],
    ["Don't send me emails.", 'UNSUBSCRIBE'],
    ['I unsubscribed from your list, why am I still getting these?', 'UNSUBSCRIBE'],
    ['Remove this address from your list please', 'UNSUBSCRIBE'],
    ['Please remove my email from your list.', 'UNSUBSCRIBE'],
    ['Stop sending me these emails.', 'UNSUBSCRIBE'],
    ['Quit mailing me.', 'UNSUBSCRIBE'],
    ['Please opt me out.', 'UNSUBSCRIBE'],
  ]));

  step('R14 our own subject quoted back is never read (template or the sent touch\'s subject); any other subject counts only as a bare opt-out word', () => {
    const result = table([
      ["Sounds great, let's talk.", 'INTERESTED', 'Re: A question for OptOut Pest Control'],
      ["Sounds great, let's talk.", 'INTERESTED', 'Re: A question for Take Us Off-Road Tours'],
      ["Sounds great, let's talk.", 'INTERESTED', 'Re: A question for Elder Abuse Report Line'],
      ["Sounds great, let's talk.", 'INTERESTED', 'RE: Fwd: Take Us Off-Road Tours'],
      ["Sounds great, let's talk.", 'INTERESTED', 'Re: Opt-Out', 'Opt-Out'],
      ['', 'UNSUBSCRIBE', 'Unsubscribe'],
      ['', 'UNSUBSCRIBE', 'Re: STOP'],
      ['', 'UNSUBSCRIBE', 'Opt-Out'],
    ]);
    // End to end: the router finds the sent subject through the touch's frozen batch.
    arm('subj');
    const b = batches.stageOutreachBatch(batches.freezeOutreachBatch({ timezone: BUSINESS_TZ, tenantId: 'subj', preparedFor: '2026-10-06', items: [{ ...item('subj', 1), subject: 'Opt-Out', to: 'oo@optout.example' }], screenedOut: [], senderIdentity: IDENTITY, totals: TOTALS }));
    const routed = replies.routeReply('subj', { replyId: 's1', from: 'oo@optout.example', subject: 'Re: Opt-Out', body: "Sounds great, let's talk.", receivedAt: at(32), touchId: b.items[0].itemId, providerEventId: 's1' }, REPLY_DEPS);
    assert.equal(routed.disposition, 'INTERESTED');
    assert.equal(suppressions('subj'), 0);
    return `${result} · routed reply to our "Opt-Out" subject → ${routed.disposition}, 0 suppressions`;
  });

  step('R15 "we\'re all set for Tuesday at 10" and "see you on Friday at 2" are a yes, "why not now? let\'s do it" is not a "not now"', () => table([
    ["Great, we're all set for Tuesday at 10.", 'INTERESTED'],
    ['See you on Friday at 2.', 'INTERESTED'],
    ["We're all set, thanks.", 'NOT_INTERESTED'],
    ["Why not now? Let's do it.", 'INTERESTED'],
    ['Not right now, maybe in spring.', 'NOT_NOW'],
  ]));

  step('R16 the hold comes from the address\'s most recent decisive reply: a later yes, question or referral lifts "not now"/"not interested"; an auto-reply does not; suppression is never lifted', () => {
    const HT = 'holds';
    const replied = (address: string, disposition: ReplyDisposition, minute: number) => ledger.appendOutboundEvent({ tenantId: HT, kind: 'REPLIED', touchId: null, source: 'gmail', occurredAt: at(minute), providerEventId: `h-${address}-${minute}`, replyDisposition: disposition, address });
    replied('cam@h.example', 'NOT_NOW', -14 * 24 * 60);
    replies.routeReply(HT, { replyId: 'cam2', from: 'cam@h.example', subject: 'Re: hi', body: "Things calmed down. Let's talk, what times work?", receivedAt: at(1), touchId: null, providerEventId: 'cam2' }, REPLY_DEPS);
    replied('quin@h.example', 'NOT_INTERESTED', 1); replied('quin@h.example', 'QUESTION', 2);
    replied('ref@h.example', 'NOT_INTERESTED', 1); replied('ref@h.example', 'REFERRAL', 2);
    replied('ooo@h.example', 'NOT_INTERESTED', 1); replied('ooo@h.example', 'OUT_OF_OFFICE', 2);
    replied('flip@h.example', 'INTERESTED', 1); replied('flip@h.example', 'NOT_INTERESTED', 2);
    replies.routeReply(HT, { replyId: 'u1', from: 'gone@h.example', subject: 'Re: hi', body: 'Unsubscribe me.', receivedAt: at(1), touchId: null, providerEventId: 'u1' }, REPLY_DEPS);
    replied('gone@h.example', 'INTERESTED', 2);
    const ctx = suppression.loadEligibilityContext(HT, at(3));
    const held = ['cam', 'quin', 'ref', 'ooo', 'flip'].map((n) => ctx.recentlyContacted.has(`${n}@h.example`));
    assert.deepEqual(held, [false, false, false, true, true]);
    assert.equal(ctx.suppressed.get('gone@h.example'), 'UNSUBSCRIBE', 'a later yes never lifts a suppression');
    assert.equal(replies.listPendingReplyDrafts(HT).length, 1, "cam's booking draft exists");
    return 'cam/quin/ref lifted · ooo and flip held · gone stays suppressed';
  });

  step('R17 an ARF recipient that is a placeholder ("redacted@…") or an address this tenant never mailed suppresses nothing and trips, like a missing one', () => {
    const run = (tenant: string, rcpt: string) => {
      arm(tenant);
      sendTo(tenant, `${tenant}-t1`, 'real@aol.example', 33);
      const routed = replies.routeReply(tenant, fbl(`${tenant}-a`, ARF(rcpt)), deps);
      return { routed, sup: suppressions(tenant), state: control.getOutboundControl(tenant).state };
    };
    const outcomes = [run('arf5', 'redacted@aol.example'), run('arf6', 'stranger@aol.example'), run('arf7', 'xxxx@aol.example')];
    for (const o of outcomes) {
      assert.equal(o.routed.action.kind, 'OWNER_REVIEW');
      assert.equal(o.sup, 0);
      assert.equal(o.state, 'TRIPPED');
    }
    return 'redacted@ / stranger@ / xxxx@ → 0 suppressions, OWNER_REVIEW, TRIPPED';
  });

  step('R18 our unquoted footer is stripped even when the configured postal address spans lines (normalised exactly as the freeze writes it)', () => {
    const multi = { ...IDENTITY, postalAddress: '100 N Central Ave\nPhoenix, AZ 85004' };
    const frozen = batches.freezeOutreachBatch({ timezone: BUSINESS_TZ, tenantId: 'r18', preparedFor: '2026-10-06', items: [item('r18', 1)], screenedOut: [], senderIdentity: multi, totals: TOTALS });
    const body = `Sounds good, Tuesday?\n\n${frozen.items[0].body}`;
    assert.match(frozen.items[0].body, /100 N Central Ave Phoenix, AZ 85004/);
    assert.doesNotMatch(replies.newTextOnly(body, multi), /unsubscribe/i);
    assert.equal(replies.classifyReply({ replyId: 'r18', from: 'x@r18.example', subject: 'Re: hi', body, receivedAt: at(30), touchId: null, providerEventId: 'r18' }, multi).disposition, 'INTERESTED');
    return 'multi-line postal footer stripped · INTERESTED, not UNSUBSCRIBE';
  });

  step('R19 an interested lead whose email "went to spam" gets a booking draft: no suppression, no stop, still ARMED', () => {
    const PT = 'pat';
    arm(PT);
    sendTo(PT, 'pat-t1', 'pat@lead.example', 1);
    const routed = replies.routeReply(PT, { replyId: 'p1r', from: 'Pat <pat@lead.example>', subject: 'Re: A question for Pat Co', body: "Your email went to spam, glad I found it. Sounds great, let's talk Thursday.", receivedAt: at(2), touchId: null, providerEventId: 'p1r' }, REPLY_DEPS);
    assert.equal(routed.disposition, 'INTERESTED');
    assert.equal(routed.action.kind, 'DRAFTED');
    assert.equal(suppressions(PT), 0);
    assert.equal(kill.checkAndTripOutbound(PT).tripped, false);
    assert.equal(control.getOutboundControl(PT).state, 'ARMED');
    return `${routed.disposition} → ${routed.action.kind} · suppressions 0 · ARMED`;
  });

  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
