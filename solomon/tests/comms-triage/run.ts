#!/usr/bin/env tsx
// COMMS TRIAGE proof — the ranking must be deterministic, put a known merchant with
// urgency at the top (HIGH), leave an unknown newsletter at the bottom (LOW), and never
// throw on missing fields or fabricate a sender/subject.
import { createResultsHarness } from '../meta-governance/setup.js';
import { triageInbox } from '../../server/src/runtime/comms-triage.js';
import type { InboxItem, TriageContext } from '../../server/src/runtime/comms-triage.js';

const NOW = '2026-08-06T13:00:00.000Z';

const context: TriageContext = {
  knownContacts: [
    { email: 'lily@lacarretadelily.com', name: 'La Carreta De Lily', weight: 55 },
    { email: 'ops@merchant.example', name: 'Merchant Ops', weight: 40 },
  ],
  now: NOW,
};

const items: InboxItem[] = [
  {
    id: 'm-merchant-urgent',
    from: 'lily@lacarretadelily.com',
    fromName: 'La Carreta De Lily',
    subject: 'URGENT: payment terminal down — please reply',
    snippet: 'Our Clover terminal stopped taking payment during lunch. Past due invoice too?',
    receivedAt: '2026-08-06T11:30:00.000Z',
    unread: true,
    hasAttachment: false,
  },
  {
    id: 'm-newsletter-spam',
    from: 'deals@weekly-savings-blast.example',
    fromName: 'Weekly Savings Blast',
    subject: 'Your weekly deals are here',
    snippet: 'Sunglasses, hats, and more picked just for you this week.',
    receivedAt: '2026-08-06T09:00:00.000Z',
    unread: true,
    hasAttachment: false,
  },
  {
    id: 'm-known-lowkey',
    from: 'ops@merchant.example',
    fromName: 'Merchant Ops',
    subject: 'FYI weekly recap',
    snippet: 'Nothing to action, just the numbers for the week.',
    receivedAt: '2026-08-05T18:00:00.000Z',
    unread: false,
  },
  // A deliberately broken item: missing subject/snippet/receivedAt — must not throw.
  { id: 'm-broken', from: '' } as InboxItem,
];

function main(): void {
  const harness = createResultsHarness('SOLOMON COMMS TRIAGE');
  harness.start();

  const first = triageInbox(items, context);

  const merchant = first.items.find((i) => i.id === 'm-merchant-urgent');
  const newsletter = first.items.find((i) => i.id === 'm-newsletter-spam');

  harness.check(
    'TRI-01 known merchant + urgency ranks HIGH and sits first',
    !!merchant && merchant.priority === 'high' && first.items[0].id === 'm-merchant-urgent',
    `merchant=${merchant?.priority} score=${merchant?.score} top=${first.items[0]?.id}`,
  );

  harness.check(
    'TRI-02 unknown newsletter ranks LOW',
    !!newsletter && newsletter.priority === 'low',
    `newsletter=${newsletter?.priority} score=${newsletter?.score}`,
  );

  harness.check(
    'TRI-03 merchant outscores the newsletter',
    !!merchant && !!newsletter && merchant.score > newsletter.score,
    `${merchant?.score} > ${newsletter?.score}`,
  );

  // Determinism: run several times, order + scores must be byte-identical.
  const runs = [triageInbox(items, context), triageInbox(items, context), triageInbox(items, context)];
  const signature = (r: ReturnType<typeof triageInbox>) => r.items.map((i) => `${i.id}:${i.score}:${i.priority}`).join('|');
  const baseSig = signature(first);
  harness.check(
    'TRI-04 deterministic ordering + scores across runs',
    runs.every((r) => signature(r) === baseSig),
    baseSig,
  );

  // Stable, total tiebreak: two items with identical signals order by id.
  const tie: InboxItem[] = [
    { id: 'zzz', from: 'x@y.example', subject: 'hi', receivedAt: NOW },
    { id: 'aaa', from: 'x@y.example', subject: 'hi', receivedAt: NOW },
  ];
  const tied = triageInbox(tie, { now: NOW });
  harness.check(
    'TRI-05 exact ties break deterministically by id',
    tied.items[0].id === 'aaa' && tied.items[1].id === 'zzz',
    tied.items.map((i) => i.id).join(','),
  );

  // Fail-soft: the broken item is present, scored, never crashed the run.
  const broken = first.items.find((i) => i.id === 'm-broken');
  harness.check(
    'TRI-06 fail-soft on missing fields (no throw, item still ranked)',
    !!broken && typeof broken.score === 'number' && Array.isArray(broken.reasons),
    `broken score=${broken?.score}`,
  );

  // Never fabricates: reasons only reference real signals; the newsletter (unknown sender)
  // must NOT carry a "known contact" reason.
  harness.check(
    'TRI-07 never fabricates a known-contact reason for an unknown sender',
    !!newsletter && !newsletter.reasons.some((r) => r.includes('known contact')),
    JSON.stringify(newsletter?.reasons),
  );

  // Counts reconcile with the items.
  const c = first.counts;
  harness.check(
    'TRI-08 counts reconcile with ranked items',
    c.total === first.items.length &&
      c.high + c.medium + c.low === c.total &&
      c.unread === first.items.filter((i) => i.unread === true).length,
    JSON.stringify(c),
  );

  // Empty inbox is handled.
  const empty = triageInbox([], context);
  harness.check(
    'TRI-09 empty inbox returns zeroed counts, no throw',
    empty.items.length === 0 && empty.counts.total === 0,
    JSON.stringify(empty.counts),
  );

  harness.finish();
}

main();
