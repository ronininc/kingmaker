#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { buildRevenueBrief, formatRevenueBrief, parseCrmCommand } from '../../server/src/runtime/crm-commands.js';
import type { RoninSituation } from '../../server/src/runtime/ronin-crm-mcp.js';

const liveShape: RoninSituation = {
  contacts_by_status: [
    { status: 'lead', n: 230 },
    { status: 'active', n: 6 },
    { status: 'customer', n: 8 },
    { status: 'archived', n: 56 },
  ],
  pipeline: [
    { name: 'Proposal', n: 1, value_cents: 250_000 },
    { name: 'Won', n: 2, value_cents: 400_000 },
    { name: 'Lost', n: 3, value_cents: 0 },
  ],
  meetings_by_status: [{ status: 'scheduled', n: 1 }],
  unread_replies: 2,
  active_campaigns: 0,
  revenue_received_cents: 400_000,
  payments_received: 2,
  autopilot: { enabled: false },
};

assert.equal(parseCrmCommand('show me my revenue funnel')?.kind, 'revenue-brief');
assert.equal(parseCrmCommand('what is our next best sales action?')?.kind, 'revenue-brief');
assert.equal(parseCrmCommand('what should I do next to make money?')?.kind, 'revenue-brief');
assert.equal(parseCrmCommand('what is a revenue funnel?'), null);
// Speech-to-text drops apostrophes, and "move" here is a noun — neither may lose the brief.
assert.equal(parseCrmCommand('whats my next revenue move')?.kind, 'revenue-brief');
assert.equal(parseCrmCommand('show me the revenue report for this week')?.kind, 'revenue-brief');
// Someone else's numbers are a research question, never the operator's own CRM.
assert.equal(parseCrmCommand('show me the revenue report for Nvidia'), null);
assert.equal(parseCrmCommand('give me the sales numbers of Costco'), null);

const brief = buildRevenueBrief(liveShape);
assert.match(brief.headline, /1 open deal worth \$2,500; \$4,000 received across 2 payments/);
assert.match(brief.funnel, /customers are 3% of non-archived lifecycle records/);
assert.match(brief.funnel, /Historical deal close rate: 40% \(2 won \/ 5 decided\)/);
assert.match(brief.nextAction, /Review the 2 unread replies first/);
assert.match(brief.nextAction, /explicit approval before sending/);
assert.match(brief.gaps, /lead-source and campaign attribution/);
assert.match(brief.gaps, /not a historical conversion rate/);

const empty: RoninSituation = {
  contacts_by_status: [], pipeline: [], meetings_by_status: [], unread_replies: 0,
  active_campaigns: 0, revenue_received_cents: 0, payments_received: 0,
  autopilot: { enabled: false },
};
const emptyBrief = buildRevenueBrief(empty);
assert.match(emptyBrief.funnel, /not measurable/);
assert.match(emptyBrief.nextAction, /before authorizing outreach/);
assert.doesNotMatch(emptyBrief.nextAction, /send now|sent|authorized/i);

const spoken = formatRevenueBrief(liveShape, 'Test CRM');
assert.match(spoken, /^Revenue brief from Test CRM\./);
assert.match(spoken, /Next best action:/);
assert.match(spoken, /Data gaps:/);

console.log('revenue-brief: 19/19 PASS');
