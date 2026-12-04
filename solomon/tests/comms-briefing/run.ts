#!/usr/bin/env tsx
// MORNING BRIEFING proof — the spoken line must be plain (no raw emails, no ids, no
// markdown/jargon), lead with what needs the operator, cap the named list with "and N
// more", and be honestly quiet when nothing needs them.
import { createResultsHarness } from '../meta-governance/setup.js';
import { triageInbox } from '../../server/src/runtime/comms-triage.js';
import type { InboxItem, TriageContext } from '../../server/src/runtime/comms-triage.js';
import { composeMorningBriefing } from '../../server/src/runtime/comms-briefing.js';

const NOW = '2026-08-06T13:00:00.000Z';

const context: TriageContext = {
  knownContacts: [
    { email: 'lily@lacarretadelily.com', name: 'La Carreta De Lily', weight: 55 },
    { email: 'marco@tacosdelmar.example', name: 'Marco at Tacos Del Mar', weight: 50 },
    { email: 'nina@bakerynorth.example', name: 'Nina at Bakery North', weight: 48 },
    { email: 'sam@coffeeco.example', name: 'Sam at Coffee Co', weight: 46 },
  ],
  now: NOW,
};

// Five known merchants, all urgent+business → all HIGH, so the list must be capped.
function highItem(id: string, email: string, name: string, subject: string): InboxItem {
  return {
    id,
    from: email,
    fromName: name,
    subject,
    snippet: 'Urgent: payment issue on the Clover terminal, please reply about the invoice.',
    receivedAt: '2026-08-06T11:00:00.000Z',
    unread: true,
  };
}

const items: InboxItem[] = [
  highItem('h1', 'lily@lacarretadelily.com', 'La Carreta De Lily', 'URGENT payment down'),
  highItem('h2', 'marco@tacosdelmar.example', 'Marco at Tacos Del Mar', 'ASAP invoice past due'),
  highItem('h3', 'nina@bakerynorth.example', 'Nina at Bakery North', 'Please reply about payment'),
  highItem('h4', 'sam@coffeeco.example', 'Sam at Coffee Co', 'Overdue merchant onboarding'),
  {
    id: 'lo1',
    from: 'deals@weekly-savings-blast.example',
    fromName: 'Weekly Savings Blast',
    subject: 'Your weekly deals are here',
    snippet: 'Sunglasses, hats, and more just for you.',
    receivedAt: '2026-08-06T09:00:00.000Z',
    unread: true,
  },
];

const EMAIL_RE = /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i;
const ID_RE = /\b(?:h[1-9]|lo[1-9]|m-[a-z-]+)\b/i; // any of our raw item ids
const JARGON_RE = /\b(threadId|priority|unread|snippet|receivedAt|hasAttachment|score)\b/i;
const MARKDOWN_RE = /[*#`_]|https?:\/\//;

function main(): void {
  const harness = createResultsHarness('SOLOMON COMMS BRIEFING');
  harness.start();

  const prioritized = triageInbox(items, context);
  const spoken = composeMorningBriefing(prioritized, { maxNamed: 3 });

  harness.check('BRF-01 produces a non-empty spoken line', spoken.length > 0, spoken);

  harness.check(
    'BRF-02 speaks no raw email address',
    !EMAIL_RE.test(spoken),
    spoken,
  );

  harness.check(
    'BRF-03 speaks no raw item id',
    !ID_RE.test(spoken),
    spoken,
  );

  harness.check(
    'BRF-04 uses plain words — no field-name jargon, no markdown',
    !JARGON_RE.test(spoken) && !MARKDOWN_RE.test(spoken),
    spoken,
  );

  harness.check(
    'BRF-05 leads with the count that needs the operator',
    /needs? you first/i.test(spoken),
    spoken,
  );

  // 4 HIGH items, cap 3 → names 3 and says "and 1 more".
  harness.check(
    'BRF-06 caps the spoken list with "and N more"',
    /and 1 more/i.test(spoken),
    spoken,
  );

  harness.check(
    'BRF-07 names a real merchant (does not fabricate)',
    spoken.includes('La Carreta De Lily'),
    spoken,
  );

  // Determinism.
  const again = composeMorningBriefing(triageInbox(items, context), { maxNamed: 3 });
  harness.check('BRF-08 deterministic across runs', again === spoken, `${again === spoken}`);

  // Honest empty.
  const emptyLine = composeMorningBriefing(triageInbox([], context));
  harness.check(
    'BRF-09 honest and quiet when the inbox is empty',
    /quiet/i.test(emptyLine) && /nothing needs you/i.test(emptyLine) && !EMAIL_RE.test(emptyLine),
    emptyLine,
  );

  // Nothing needs you, but low-priority mail exists.
  const onlyLow = composeMorningBriefing(
    triageInbox([items[4]], context),
  );
  harness.check(
    'BRF-10 honest when nothing needs the operator but low mail exists',
    /nothing needs you/i.test(onlyLow) && !/needs? you first/i.test(onlyLow),
    onlyLow,
  );

  harness.finish();
}

main();
