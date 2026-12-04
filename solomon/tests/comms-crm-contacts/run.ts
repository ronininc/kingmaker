// Proof that the operator's CRM feeds triage: customers map to KnownContacts with a weight
// derived from real CRM signals (known → active-in-queue → recently-contacted), and a CRM
// customer's inbound mail is actually prioritized higher than a stranger's. Pure + fail-soft.
import { createResultsHarness } from '../meta-governance/setup.js';
import { crmCustomersToKnownContacts } from '../../server/src/runtime/comms-crm-contacts.js';
import { triageInbox, type InboxItem } from '../../server/src/runtime/comms-triage.js';

const h = createResultsHarness('CRM CONTACTS → TRIAGE');
h.start();
const NOW = Date.parse('2026-08-07T09:00:00Z');
const NOW_ISO = '2026-08-07T09:00:00Z';
const daysAgo = (n: number) => new Date(NOW - n * 24 * 60 * 60 * 1000).toISOString();

async function main(): Promise<void> {
  // ── weight derivation ──
  h.check('CRM-01 a known customer with no active signal → base weight 40',
    JSON.stringify(crmCustomersToKnownContacts([{ fullName: 'Dana Ruiz', lastMessageAt: daysAgo(30), activeQueueStatus: null }], NOW)) === JSON.stringify([{ email: '', name: 'Dana Ruiz', weight: 40 }]),
    JSON.stringify(crmCustomersToKnownContacts([{ fullName: 'Dana Ruiz', lastMessageAt: daysAgo(30), activeQueueStatus: null }], NOW)));
  h.check('CRM-02 actively in the queue right now → +40 (80)',
    crmCustomersToKnownContacts([{ fullName: 'Al Vance', activeQueueStatus: 'WAITING', lastMessageAt: daysAgo(30) }], NOW)[0].weight === 80,
    String(crmCustomersToKnownContacts([{ fullName: 'Al Vance', activeQueueStatus: 'WAITING' }], NOW)[0].weight));
  h.check('CRM-03 messaged within 7 days → +20 (60)',
    crmCustomersToKnownContacts([{ fullName: 'Mel Ortiz', activeQueueStatus: null, lastMessageAt: daysAgo(2) }], NOW)[0].weight === 60,
    String(crmCustomersToKnownContacts([{ fullName: 'Mel Ortiz', lastMessageAt: daysAgo(2) }], NOW)[0].weight));
  h.check('CRM-04 active + recent → capped at 100',
    crmCustomersToKnownContacts([{ fullName: 'Kim Poe', activeQueueStatus: 'READY', lastMessageAt: daysAgo(1) }], NOW)[0].weight === 100,
    String(crmCustomersToKnownContacts([{ fullName: 'Kim Poe', activeQueueStatus: 'READY', lastMessageAt: daysAgo(1) }], NOW)[0].weight));
  h.check('CRM-05 old contact (> 7 days) gets no recency bonus',
    crmCustomersToKnownContacts([{ fullName: 'Old Friend', lastMessageAt: daysAgo(10) }], NOW)[0].weight === 40, '');

  // ── fail-soft mapping ──
  h.check('CRM-06 nameless / "Unknown Customer" rows are skipped (nothing to match on)',
    crmCustomersToKnownContacts([{ fullName: '', activeQueueStatus: 'WAITING' }, { fullName: '   ' }, { fullName: 'Unknown Customer', activeQueueStatus: 'WAITING' }], NOW).length === 0, '');
  h.check('CRM-07 email is empty (name-only matching) and the name is preserved verbatim',
    (() => { const k = crmCustomersToKnownContacts([{ fullName: 'María José Peña' }], NOW)[0]; return k.email === '' && k.name === 'María José Peña'; })(), '');
  h.check('CRM-08 undefined / empty input → []', crmCustomersToKnownContacts(undefined, NOW).length === 0 && crmCustomersToKnownContacts([], NOW).length === 0, '');

  // ── the payoff: a CRM customer's mail is prioritized over a stranger's ──
  const inbox: InboxItem[] = [
    { id: 'stranger', from: 'promo@blast.example', fromName: 'Promo Blast', subject: 'weekend sale', snippet: 'shop now', unread: true, receivedAt: NOW_ISO },
    { id: 'customer', from: 'maria@lacarreta.com', fromName: 'Maria Lopez', subject: 'quick question', snippet: 'about my order', unread: true, receivedAt: NOW_ISO },
  ];
  const contacts = crmCustomersToKnownContacts([{ fullName: 'Maria Lopez', activeQueueStatus: 'WAITING', lastMessageAt: daysAgo(1) }], NOW); // weight 100
  const withCrm = triageInbox(inbox, { knownContacts: contacts, now: NOW_ISO });
  const withoutCrm = triageInbox(inbox, { now: NOW_ISO });

  h.check('CRM-09 with CRM: the known customer ranks first, is high priority, and cites the CRM reason',
    withCrm.items[0].id === 'customer' && withCrm.items[0].priority === 'high' && withCrm.items[0].reasons.some((r) => /known contact/i.test(r)),
    JSON.stringify(withCrm.items.map((i) => ({ id: i.id, p: i.priority, s: i.score }))));
  h.check('CRM-10 without CRM: the same customer is NOT high — proving the CRM weighting caused the boost',
    (withoutCrm.items.find((i) => i.id === 'customer')?.priority ?? 'low') !== 'high',
    JSON.stringify(withoutCrm.items.map((i) => ({ id: i.id, p: i.priority, s: i.score }))));

  // ── name-match must be whole-token, not substring (closes the queue-jump exploit) ──
  const shortContact = [{ email: '', name: 'Al', weight: 100 }]; // a short CRM first name
  const impostor: InboxItem[] = [{ id: 'impostor', from: 'stranger@nowhere.example', fromName: 'Michael Palmer', subject: 'hi', unread: true, receivedAt: NOW_ISO }];
  const impostorTriaged = triageInbox(impostor, { knownContacts: shortContact, now: NOW_ISO }).items[0];
  h.check('CRM-11 a stranger whose name merely CONTAINS a short CRM name ("al" in "Palmer") is NOT matched or boosted',
    impostorTriaged.priority !== 'high' && !impostorTriaged.reasons.some((r) => /known contact/i.test(r)),
    JSON.stringify({ p: impostorTriaged.priority, reasons: impostorTriaged.reasons }));

  const legit: InboxItem[] = [{ id: 'legit', from: 'x@y.example', fromName: 'Maria Lopez Jr', subject: 'hi', unread: true, receivedAt: NOW_ISO }];
  const legitTriaged = triageInbox(legit, { knownContacts: [{ email: '', name: 'Maria Lopez', weight: 100 }], now: NOW_ISO }).items[0];
  h.check('CRM-12 a real whole-token overlap ("Maria Lopez" ⊆ "Maria Lopez Jr") still matches',
    legitTriaged.priority === 'high' && legitTriaged.reasons.some((r) => /known contact/i.test(r)), JSON.stringify({ p: legitTriaged.priority }));

  h.finish();
  process.exit(0);
}
void main();
