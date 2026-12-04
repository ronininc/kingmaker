#!/usr/bin/env tsx
/**
 * OUTBOUND SCREEN + PLAN (remake belt "autonomous except the send", slice 1, architecture §5.2–§5.3)
 *
 *   S01–S06  send eligibility: only a verifier-'deliverable' address passes; suppression always wins and
 *            is permanent; the screen order is fixed; the verifier is never needed for an address a
 *            cheaper rule already excludes.
 *   P01–P06  the per-mailbox planner: cap min(dailyCap, 50), spacing max(minSpacingSec, 60), window with an
 *            exclusive end, mailbox-local day, earliest slot first with ties by config order, no randomness.
 *
 * Hermetic: SQLite under a temp dir, a pinned outbound clock, and fetch replaced by a spy that must stay at 0.
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/outbound-screen-plan/run.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrapMetaGovernanceStorage, createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-outbound-screen-plan-');
const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

let networkCalls = 0;
globalThis.fetch = (async () => { networkCalls += 1; throw new Error('NETWORK_FORBIDDEN_IN_THIS_SUITE'); }) as typeof fetch;

const T0 = Date.parse('2026-10-06T12:45:00.000Z'); // Tue 6 Oct 2026, 05:45 in Phoenix
const daysAgo = (d: number): string => new Date(T0 - d * 86_400_000).toISOString();

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON OUTBOUND SCREEN + PLAN');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const store = await import('../../server/src/runtime/outbound/store.js');
  const suppression = await import('../../server/src/runtime/outbound/suppression.js');
  const ledger = await import('../../server/src/runtime/outbound/attribution-ledger.js');
  const planner = await import('../../server/src/runtime/outbound/mailbox-planner.js');
  const { getDb } = await import('../../server/src/storage/db.js');
  const { screenSendEligibility, needsVerification, recordSuppression, loadEligibilityContext, normalizeAddress } = suppression;
  const { planSendSchedule } = planner;
  type Candidate = import('../../server/src/runtime/outbound/suppression.js').Candidate;
  type MailboxConfig = import('../../server/src/runtime/outbound/mailbox-planner.js').MailboxConfig;

  store.__setOutboundClock(() => new Date(T0));
  const NOW = new Date(T0).toISOString();

  const step = (name: string, fn: () => string): void => {
    try { harness.check(name, true, fn()); } catch (error) { harness.check(name, false, error instanceof Error ? error.message : String(error)); }
  };

  // ── S: eligibility ───────────────────────────────────────────────────────────────────────────
  const TENANT = 'screen';
  recordSuppression({ tenantId: TENANT, key: 'bob@echo.example', reason: 'UNSUBSCRIBE', source: 'reply-router:gmail', evidenceRef: 'reply:r-1' });
  recordSuppression({ tenantId: TENANT, scope: 'domain', key: 'blocked.example', reason: 'MANUAL', source: 'owner', evidenceRef: 'owner:robbie' });

  step('S01 six candidates: 1 eligible, then PATTERN_UNVERIFIED, SUPPRESSED_UNSUBSCRIBE, SUPPRESSED_DOMAIN, VERIFIER_NOT_DELIVERABLE, INVALID_SYNTAX', () => {
    const ctx = loadEligibilityContext(TENANT, NOW);
    const six: Candidate[] = [
      { contactKey: 'c1', address: 'ann@acme.example', observed: true, verifier: 'deliverable' },
      { contactKey: 'c2', address: 'info@bravo.example', observed: false, verifier: 'unknown' },
      { contactKey: 'c3', address: 'bob@echo.example', observed: true, verifier: 'deliverable' },
      { contactKey: 'c4', address: 'sales@blocked.example', observed: true, verifier: 'deliverable' },
      { contactKey: 'c5', address: 'kim@delta.example', observed: true, verifier: 'risky' },
      { contactKey: 'c6', address: 'not-an-address', observed: true, verifier: 'deliverable' },
    ];
    const results = six.map((c) => screenSendEligibility(c, ctx));
    const reasons = results.map((r) => (r.eligible ? 'ELIGIBLE' : r.reason));
    assert.deepEqual(reasons, ['ELIGIBLE', 'PATTERN_UNVERIFIED', 'SUPPRESSED_UNSUBSCRIBE', 'SUPPRESSED_DOMAIN', 'VERIFIER_NOT_DELIVERABLE', 'INVALID_SYNTAX']);
    assert.equal(results.filter((r) => r.eligible).length, 1);
    // No address at all is its own reason, ahead of syntax.
    const none = screenSendEligibility({ contactKey: 'c7', address: null, observed: false, verifier: 'deliverable' }, ctx);
    assert.equal(none.eligible ? 'ELIGIBLE' : none.reason, 'NO_ADDRESS');
    return reasons.join(', ');
  });

  step('S02 " A@X.io " matches the suppressed a@x.io (trim + lowercase before every check)', () => {
    recordSuppression({ tenantId: TENANT, key: 'a@x.io', reason: 'UNSUBSCRIBE', source: 'reply-router:gmail', evidenceRef: 'reply:r-2' });
    assert.equal(normalizeAddress(' A@X.io '), 'a@x.io');
    const r = screenSendEligibility({ contactKey: 'cx', address: ' A@X.io ', observed: true, verifier: 'deliverable' }, loadEligibilityContext(TENANT, NOW));
    assert.equal(r.eligible ? 'ELIGIBLE' : r.reason, 'SUPPRESSED_UNSUBSCRIBE');
    return `screen(' A@X.io ') = ${r.eligible ? 'ELIGIBLE' : r.reason}`;
  });

  step('S03 re-recording a suppression gives created:false and leaves exactly 1 row', () => {
    const first = recordSuppression({ tenantId: TENANT, key: 'dup@hotel.example', reason: 'BOUNCE_HARD', source: 'reply-router:gmail', evidenceRef: 'reply:r-3' });
    const again = recordSuppression({ tenantId: TENANT, key: 'dup@hotel.example', reason: 'BOUNCE_HARD', source: 'reply-router:gmail', evidenceRef: 'reply:r-4' });
    const upper = recordSuppression({ tenantId: TENANT, key: ' DUP@Hotel.Example ', reason: 'BOUNCE_HARD', source: 'crm', evidenceRef: 'crm:e-1' });
    const rows = Number((getDb().prepare("SELECT COUNT(*) AS n FROM ob_suppressions WHERE tenant_id = ? AND key = 'dup@hotel.example'").get(TENANT) as { n: number }).n);
    assert.equal(first.created, true);
    assert.equal(again.created, false);
    assert.equal(upper.created, false);
    assert.equal(rows, 1);
    return `created ${first.created}/${again.created}/${upper.created}, rows=${rows}`;
  });

  step('S04 suppression exports no un-suppress/removal function and its source has no DELETE', () => {
    const exported = Object.keys(suppression).filter((k) => /unsuppress|delete|remove|lift|clear|purge|undo/i.test(k));
    assert.deepEqual(exported, []);
    const src = readFileSync(join(root, 'server', 'src', 'runtime', 'outbound', 'suppression.ts'), 'utf8');
    assert.doesNotMatch(src, /\bDELETE\b/);
    assert.doesNotMatch(src, /UPDATE\s+ob_suppressions/i);
    return `exports: ${Object.keys(suppression).sort().join(', ')}`;
  });

  step('S05 MX-only (verifier "unknown") is never eligible, observed or guessed; an unknown verdict string fails closed', () => {
    const ctx = loadEligibilityContext(TENANT, NOW);
    const guessed = screenSendEligibility({ contactKey: 'g', address: 'info@india.example', observed: false, verifier: 'unknown' }, ctx);
    const seen = screenSendEligibility({ contactKey: 's', address: 'owner@india.example', observed: true, verifier: 'unknown' }, ctx);
    const odd = screenSendEligibility({ contactKey: 'o', address: 'owner@juliet.example', observed: true, verifier: 'valid' as Candidate['verifier'] }, ctx);
    assert.equal(guessed.eligible, false);
    assert.equal(seen.eligible, false);
    assert.equal(odd.eligible, false);
    return `guessed=${guessed.eligible ? 'ELIGIBLE' : guessed.reason} observed=${seen.eligible ? 'ELIGIBLE' : seen.reason} 'valid'=${odd.eligible ? 'ELIGIBLE' : odd.reason}`;
  });

  step('S06 needsVerification is false for suppressed and recently contacted addresses (the verifier is never paid for them)', () => {
    const sendTo = (address: string, when: string, id: string): void => {
      ledger.appendOutboundEvent({ tenantId: TENANT, kind: 'STAGED', touchId: id, source: 'local', occurredAt: when, segmentId: 'seg-old', campaignId: 'camp-0', address, contactKey: id });
      ledger.appendOutboundEvent({ tenantId: TENANT, kind: 'SENT', touchId: id, source: 'crm', occurredAt: when, providerEventId: `sent-${id}`, providerMessageId: `msg-${id}` });
    };
    sendTo('recent@foxtrot.example', daysAgo(30), 't-recent');
    sendTo('ancient@golf.example', daysAgo(120), 't-ancient');
    const ctx = loadEligibilityContext(TENANT, NOW);
    const c = (address: string): Candidate => ({ contactKey: address, address, observed: true, verifier: 'unknown' });
    assert.equal(needsVerification(c('bob@echo.example'), ctx), false, 'suppressed address');
    assert.equal(needsVerification(c('x@blocked.example'), ctx), false, 'suppressed domain');
    assert.equal(needsVerification(c('recent@foxtrot.example'), ctx), false, 'sent 30 days ago');
    assert.equal(needsVerification(c('ancient@golf.example'), ctx), true, 'sent 120 days ago is outside the 90-day window');
    assert.equal(needsVerification(c('fresh@kilo.example'), ctx), true, 'clean address');
    const recent = screenSendEligibility(c('recent@foxtrot.example'), ctx);
    assert.equal(recent.eligible ? 'ELIGIBLE' : recent.reason, 'RECENTLY_CONTACTED');
    return 'suppressed/domain/recent → false; 120-day-old send and clean → true';
  });

  // ── P: planner ───────────────────────────────────────────────────────────────────────────────
  // Slice 2: a mailbox's day is an IANA zone (DST-correct), not a fixed offset. 'UTC' and 'America/Phoenix' (both
  // without DST) give exactly the instants the fixed offsets 0 and −420 gave, so every expectation is unchanged.
  const mbx = (id: string, dailyCap: number, minSpacingSec = 300, timezone = 'UTC'): MailboxConfig => ({
    mailboxId: id, address: `${id}@ronin.example`, dailyCap, minSpacingSec, window: { startMinute: 9 * 60, endMinute: 17 * 60 }, timezone,
  });
  const items = (n: number) => Array.from({ length: n }, (_, k) => ({ itemId: `i${k + 1}` }));
  const hhmm = (iso: string): string => iso.slice(11, 16);
  const byMailbox = (plan: ReturnType<typeof planSendSchedule>, id: string): string[] => plan.slots.filter((s) => s.mailboxId === id).map((s) => hhmm(s.plannedAt));
  const P01_INPUT = { items: items(7), mailboxes: [mbx('m1', 3), mbx('m2', 2)], sentHistory: [] as Array<{ mailboxId: string; sentAt: string }>, now: '2026-10-06T08:00:00.000Z' };

  step('P01 caps 3/2, spacing 300 s, window 09–17, now 08:00Z, 7 items: m1 09:00/09:05/09:10, m2 09:00/09:05, 2 CAP_REACHED', () => {
    const plan = planSendSchedule(P01_INPUT);
    assert.deepEqual(byMailbox(plan, 'm1'), ['09:00', '09:05', '09:10']);
    assert.deepEqual(byMailbox(plan, 'm2'), ['09:00', '09:05']);
    assert.deepEqual(plan.deferred, [{ itemId: 'i6', reason: 'CAP_REACHED' }, { itemId: 'i7', reason: 'CAP_REACHED' }]);
    assert.deepEqual(plan.slots.slice(0, 2).map((s) => s.mailboxId), ['m1', 'm2'], 'a tie at 09:00 goes to the mailbox listed first');
    return `m1 ${byMailbox(plan, 'm1').join('/')} · m2 ${byMailbox(plan, 'm2').join('/')} · deferred ${plan.deferred.map((d) => d.reason).join(',')}`;
  });

  step('P02 m1 already sent 3 today: m2 gets 2 slots, 5 deferred', () => {
    const plan = planSendSchedule({ ...P01_INPUT, sentHistory: ['07:00', '07:05', '07:10'].map((t) => ({ mailboxId: 'm1', sentAt: `2026-10-06T${t}:00.000Z` })) });
    assert.deepEqual(byMailbox(plan, 'm1'), []);
    assert.deepEqual(byMailbox(plan, 'm2'), ['09:00', '09:05']);
    assert.equal(plan.deferred.length, 5);
    assert.ok(plan.deferred.every((d) => d.reason === 'CAP_REACHED'));
    assert.deepEqual(plan.perMailbox.m1, { cap: 3, alreadySent: 3, planned: 0 });
    return `m2 ${byMailbox(plan, 'm2').join('/')} · ${plan.deferred.length} CAP_REACHED`;
  });

  step('P03 m1 only, 3 items, now 16:58: 1 slot, 2 OUTSIDE_WINDOW (the window end is exclusive)', () => {
    const plan = planSendSchedule({ items: items(3), mailboxes: [mbx('m1', 3)], sentHistory: [], now: '2026-10-06T16:58:00.000Z' });
    assert.deepEqual(byMailbox(plan, 'm1'), ['16:58']);
    assert.deepEqual(plan.deferred.map((d) => d.reason), ['OUTSIDE_WINDOW', 'OUTSIDE_WINDOW']);
    return `slot ${byMailbox(plan, 'm1').join('')} · deferred ${plan.deferred.map((d) => d.reason).join(',')}`;
  });

  step('P04 cap 500 clamps to 50 and spacing 5 s clamps to 60 s; a Phoenix-zone mailbox plans in its local day', () => {
    const plan = planSendSchedule({ items: items(3), mailboxes: [mbx('m1', 500, 5)], sentHistory: [], now: '2026-10-06T08:00:00.000Z' });
    assert.equal(plan.perMailbox.m1.cap, planner.HARD_MAX_DAILY_PER_MAILBOX);
    assert.equal(plan.perMailbox.m1.cap, 50);
    const gaps = plan.slots.slice(1).map((s, k) => (Date.parse(s.plannedAt) - Date.parse(plan.slots[k].plannedAt)) / 1000);
    assert.deepEqual(gaps, [60, 60]);
    // 05:45 Phoenix → the first slot is 09:00 Phoenix = 16:00Z, and yesterday's Phoenix sends do not count today.
    const phx = planSendSchedule({ items: items(1), mailboxes: [mbx('p1', 1, 180, 'America/Phoenix')], sentHistory: [{ mailboxId: 'p1', sentAt: '2026-10-06T06:30:00.000Z' }], now: new Date(T0).toISOString() });
    assert.equal(phx.slots[0]?.plannedAt, '2026-10-06T16:00:00.000Z');
    assert.equal(phx.perMailbox.p1.alreadySent, 0, '06:30Z is 23:30 the previous Phoenix day');
    return `cap=${plan.perMailbox.m1.cap} gaps=${gaps.join('/')}s · phoenix first slot ${phx.slots[0]?.plannedAt}`;
  });

  step('P05 the same input gives a deep-equal plan (no randomness)', () => {
    const a = planSendSchedule(P01_INPUT);
    const b = planSendSchedule(JSON.parse(JSON.stringify(P01_INPUT)));
    assert.deepEqual(a, b);
    return `${a.slots.length} slots, ${a.deferred.length} deferred, identical twice`;
  });

  step('P06 no mailboxes: every item is NO_MAILBOX (and the network spy stayed at 0 for the whole suite)', () => {
    const plan = planSendSchedule({ items: items(4), mailboxes: [], sentHistory: [], now: '2026-10-06T08:00:00.000Z' });
    assert.equal(plan.slots.length, 0);
    assert.deepEqual(plan.deferred.map((d) => d.reason), ['NO_MAILBOX', 'NO_MAILBOX', 'NO_MAILBOX', 'NO_MAILBOX']);
    assert.equal(networkCalls, 0);
    return `deferred ${plan.deferred.length} NO_MAILBOX · network calls ${networkCalls}`;
  });

  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
