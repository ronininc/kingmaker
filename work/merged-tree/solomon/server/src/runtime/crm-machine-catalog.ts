// CRM MACHINE CATALOG — the operator's Ronin Inc CRM (https://www.ronininc.org/admin, his logged-in Chrome) as DATA,
// for Sol Ghost in the Kingmaker seat (operator 2026-10-08: "i would like it to drive my crm the same way … it gets
// plugged in as kingmaker into my crm … it should run my deal machines my content machine, my blog machine my bots
// making money all that"). Ghost drives the CRM's OWN buttons by hand, wherever the CRM is open — never its API, never
// an MCP token. One planner (ghost-hands-lane.ts + kingmaker-by-hands.ts) reads this table; there is no branch per
// machine in the planner.
//
// Inventory source: ronininc-site origin/main (8b9c461, 2026-10-08) public/admin/admin.js + newsletter.js, clipper.js,
// station.js, starnet-brief.js, bots.js, close.js; worker/*.ts. Labels are the VISIBLE words (the hands read pages
// with Apple Vision when Chrome keeps web content out of the accessibility tree). `selector`/`ghost` name the element
// in the admin source (and the data-ghost id added on ronininc-site feat/ghost-hand-labels) for people and for the
// accessibility path.
//
// Classes of control:
//   run    INTERNAL, reversible work (discover, enrich, draft, generate, stage, scan). Ghost may press these after the
//          operator's yes — tonight's run is one yes for the exact list read back. A `skipIf` status means the press
//          would no longer be internal (an active campaign auto-queues new leads for delivery) and it is held.
//   gated  OUTBOUND or money (send, publish, approve-to-send, list, order). Only ever pressed in the morning, one batch
//          control per spoken yes, never per item silently. `attest` controls need a human-ticked attestation Ghost
//          never ticks; `perItem` controls are listed for him, never swept; `arm2` controls take the CRM's own
//          two-tap confirm (the second tap is part of the same yes).

/** One control on a CRM tab. */
export interface CrmControl {
  /** The visible words (alternatives with `|`; a trailing `*` matches the start of a line). */
  label: string;
  /** The element in ronininc-site's admin source. */
  selector: string;
  /** data-ghost id on ronininc-site feat/ghost-hand-labels. */
  ghost?: string;
  /** What pressing it does, in plain words. */
  does: string;
  /** The CRM's two-tap confirm: the first tap relabels the button "Tap again to …". */
  arm2?: boolean;
  /** Needs a human-ticked attestation checkbox: Ghost never presses it. */
  attest?: boolean;
  /** Acts on the whole reviewed queue (a batch control) — the only gated kind "send all" presses. */
  batch?: boolean;
  /** One item at a time (listed for him; never swept). */
  perItem?: boolean;
  /** Status words that make this press NOT internal any more (then it is held, with this reason). */
  skipIf?: { status: RegExp; why: string };
  /** Why the hands cannot press it as it stands (duplicate visible label, icon-only, the label fence). */
  handsBlocked?: string;
}

export interface CrmMachine {
  id: string;
  name: string;
  /** How he names it ("deal machine", "content machine"). */
  spoken: readonly string[];
  /** The admin route (location.hash). */
  tab: string;
  /** A hash-only view cannot be cold-loaded (it falls back to the map): load this real tab first. */
  viaTab?: string;
  /** Words on the tab that carry its status (metric names, chips). */
  status: readonly string[];
  /** View switches on the page before its controls show (internal; part of the same yes). */
  prep?: readonly CrmControl[];
  run: readonly CrmControl[];
  gated: readonly CrmControl[];
  /** Nothing to run by hand (bookkeeping, paper-only trading, a cron). */
  readOnly?: string;
  worker: string;
}

const C = (c: CrmControl): CrmControl => c;

export const CRM_MACHINES: readonly CrmMachine[] = Object.freeze([
  {
    id: 'outreach', name: 'Email outreach', spoken: ['outreach', 'email outreach', 'outreach machine', 'email machine', 'lead machine', 'leads machine', 'campaign', 'lead finder', 'cold email'],
    tab: 'campaigns', viaTab: 'leadhub', worker: 'worker/outreach*.ts, worker/lead-generation.ts',
    status: ['Delivery', 'Sent today', 'Queued', 'Replies', '24/7 running', 'Draft'],
    run: [
      C({ label: 'Scout businesses', selector: '#ovp-go', ghost: 'outreach-scout', does: 'scouts new businesses (POST /leadgen/prospects)' }),
      C({ label: 'Find decision-makers', selector: '#ovp-dm', ghost: 'outreach-find-dm', does: 'finds decision-makers for scouted leads (POST /leadgen/enrich-dm)' }),
      C({ label: 'Check now', selector: '#sync-replies', ghost: 'outreach-sync-replies', does: 'pulls new replies in (POST /outreach/sync)' }),
      C({ label: 'Find leads now', selector: '#generate-leads', ghost: 'outreach-find-leads', does: 'finds new matching leads (POST /outreach/generate)',
        skipIf: { status: /24\/7 running/i, why: 'the campaign is running 24/7, so new leads would be queued straight for delivery' } }),
    ],
    gated: [
      C({ label: 'Send all now', selector: '#oc-send-all', ghost: 'outreach-send-all', does: 'sends every queued outreach email now (up to 40)', batch: true }),
      C({ label: 'Start 24/7 sending', selector: '#toggle-campaign', ghost: 'outreach-start-247', does: 'starts round-the-clock sending' }),
    ],
  },
  {
    id: 'replies', name: 'Reply follow-ups', spoken: ['reply machine', 'replies', 'follow ups', 'follow-ups', 'reply batch', 'follow up machine'],
    tab: 'brief', worker: 'worker/reply-followup.ts',
    status: ['Reply follow-ups', 'drafted', 'approved'],
    prep: [C({ label: 'Classic brief', selector: '[data-hq="classic"]', ghost: 'brief-classic', does: 'switches the Daily Brief to its classic view, where the reply card is' })],
    run: [C({ label: 'Draft now', selector: '#rf-run', ghost: 'replies-draft', does: 'drafts replies to new answers (POST /reply-followup/run)' })],
    gated: [
      C({ label: 'Approve batch', selector: '#rf-approve', ghost: 'replies-approve-batch', does: 'approves the drafted reply batch (bound to its hash)', batch: true, arm2: true }),
      C({ label: 'Send All approved', selector: '#rf-send', ghost: 'replies-send-all', does: 'sends every approved reply (the reply-send daemon must be armed)', batch: true, arm2: true }),
    ],
  },
  {
    id: 'autopilot', name: 'Pipeline Autopilot', spoken: ['autopilot', 'pipeline autopilot', 'booking machine', 'meeting machine'],
    tab: 'autopilot', worker: 'worker/autopilot.ts',
    status: ['Interested (pending)', 'Booking links sent', 'Meetings proposed', 'Meetings booked', 'Unread replies'],
    readOnly: 'it runs on its own every five minutes; there is no run button',
    run: [],
    gated: [C({ label: 'Send booking link', selector: '[data-ap-send]', does: 'emails one booking link', perItem: true, handsBlocked: 'one button per meeting with the same label' })],
  },
  {
    id: 'content', name: 'Content Studio', spoken: ['content machine', 'content', 'content studio', 'studio', 'social machine', 'posts'],
    tab: 'cadence', viaTab: 'studio', worker: 'worker/content-studio.ts, worker/content-writer.ts',
    status: ['Draft', 'Approved', 'Posted', 'draft', 'scheduled', 'published', 'failed'],
    run: [
      C({ label: 'Generate advert now', selector: '#cad-gen-a', ghost: 'content-gen-advert', does: 'drafts an advert post (POST /studio/cadence/generate)' }),
      C({ label: 'Generate complex now', selector: '#cad-gen-c', ghost: 'content-gen-complex', does: 'drafts a long-form post (POST /studio/cadence/generate)' }),
    ],
    gated: [
      C({ label: 'Schedule post', selector: '#cs-schedule', ghost: 'content-schedule', does: 'queues a post the publisher sends live', perItem: true }),
      C({ label: 'Mark posted', selector: '[data-cad-act]', does: 'records a post as posted', perItem: true, handsBlocked: 'one button per post with the same label' }),
    ],
  },
  {
    id: 'blog', name: 'Auto Blog', spoken: ['blog machine', 'blog', 'auto blog', 'blog network'],
    tab: 'blog', viaTab: 'studio', worker: 'worker/blog*.ts',
    status: ['Published', 'Total posts', 'Views', 'Blogs in network', 'Daily spots'],
    run: [C({ label: 'Draft one with AI', selector: '#bp-ai', ghost: 'blog-draft-ai', does: 'drafts one blog post (POST /blog/generate)' })],
    gated: [
      C({ label: 'Publish now', selector: '#bp-publish', ghost: 'blog-publish-now', does: 'publishes the open draft live', arm2: true, perItem: true }),
      C({ label: 'Queue for next spot', selector: '[data-blog-act=queue]', does: 'queues a post for the next daily spot (it then publishes on its own)', arm2: true, perItem: true }),
    ],
  },
  {
    id: 'newsletter', name: 'The Ronin Dispatch (newsletter)', spoken: ['newsletter machine', 'newsletter', 'dispatch', 'the dispatch', 'ronin dispatch'],
    tab: 'newsletter', worker: 'worker/newsletter*.ts',
    status: ['confirmed subscribers', 'to review or send', 'DRY RUN', 'Caps & pacing'],
    run: [
      C({ label: 'Check triggers now', selector: '[data-nl=check]', ghost: 'newsletter-check', does: 'checks for things worth an issue' }),
      C({ label: 'Draft a news issue now', selector: '[data-nl=news]', ghost: 'newsletter-draft-news', does: 'drafts a news issue' }),
    ],
    gated: [
      C({ label: 'Approve', selector: '[data-nl=approve]', ghost: 'newsletter-approve', does: 'publishes the blog post and queues the email', arm2: true, perItem: true }),
      C({ label: 'Send now', selector: '[data-nl=sendnext] / [data-nl=send]', ghost: 'newsletter-send-next', does: 'sends an issue to subscribers', perItem: true, handsBlocked: 'two buttons both read "Send now"' }),
    ],
  },
  {
    id: 'wholesale', name: 'Deal Finder (wholesale)', spoken: ['deal machine', 'deals', 'deal finder', 'wholesale', 'wholesale machine', 'real estate machine', 'acquisitions', 'property machine'],
    tab: 'dealfinder', viaTab: 'wholesale', worker: 'worker/deal-finder.ts, worker/acquisitions.ts',
    status: ['Properties', 'Hot (score', 'Absentee owners', 'Active cash buyers', 'deals'],
    run: [
      C({ label: 'Pull & score', selector: '#df-run', ghost: 'deals-pull-score', does: 'pulls and scores new properties (POST /deal-finder/ingest)' }),
      C({ label: 'Find cash buyers', selector: '#df-buyers', ghost: 'deals-find-buyers', does: 'finds active cash buyers' }),
      C({ label: 'Scan hazards', selector: '#df-hazards', ghost: 'deals-scan-hazards', does: 'scans the deals for hazards' }),
      C({ label: 'Re-score', selector: '#df-rescore', ghost: 'deals-rescore', does: 're-scores the deal list' }),
    ],
    gated: [
      C({ label: 'Approve all*', selector: '#df-batch-approve', does: 'approves every seller letter', batch: true, attest: true }),
      C({ label: 'Send approved buyer sheets', selector: '[data-op=dp-transmit]', ghost: 'deals-send-buyer-sheets', does: 'sends the approved buyer sheets', batch: true, arm2: true }),
    ],
  },
  {
    id: 'flipper', name: 'Car Flipper', spoken: ['car machine', 'flipper', 'car flipper', 'flip machine', 'cars'],
    tab: 'flipper', worker: 'worker/flipper.ts',
    status: ['flips'],
    readOnly: 'its buttons act on one car at a time; nothing goes out from it',
    run: [], gated: [],
  },
  {
    id: 'opportunities', name: 'Opportunities (bids)', spoken: ['bid machine', 'bids', 'opportunities', 'contracts machine', 'rfp machine'],
    tab: 'opportunities', worker: 'worker/opportunities*.ts',
    status: ['New', 'Shortlisted', 'Bid ready', 'Submitted'],
    run: [C({ label: 'Sync API sources', selector: '#sync-all-markets', ghost: 'opps-sync', does: 'pulls new opportunities from every source (POST /opportunities/sync)' })],
    gated: [],
  },
  {
    id: 'store', name: 'Ronin Store marketing', spoken: ['store machine', 'store', 'shop', 'store emails', 'cart reminders'],
    tab: 'store', worker: 'worker/store*.ts, worker/commerce.ts',
    status: ['Store metrics', 'Open', 'Closed'],
    run: [C({ label: 'Draft abandoned-checkout reminders', selector: '[data-op=sm-sweep]', ghost: 'store-draft-reminders', does: 'drafts reminder emails for abandoned carts', handsBlocked: 'its label carries "checkout", which the money-label fence refuses' })],
    gated: [
      C({ label: 'Approve batch', selector: '[data-op=sm-approve]', ghost: 'store-approve-batch', does: 'approves the drafted reminder batch', batch: true, arm2: true }),
      C({ label: 'Send approved', selector: '[data-op=sm-send]', ghost: 'store-send-approved', does: 'sends the approved reminder emails', batch: true, arm2: true }),
    ],
  },
  {
    id: 'ebay', name: 'eBay', spoken: ['ebay machine', 'ebay', 'listings'],
    tab: 'ebay', worker: 'worker/ebay*.ts',
    status: ['connected', 'not connected', 'awaiting'],
    run: [],
    gated: [C({ label: 'Approve', selector: '[data-eb-approve]', does: 'lists one item on eBay', perItem: true, handsBlocked: 'three different buttons read "Approve"' })],
  },
  {
    id: 'dropship', name: 'Dropshipping', spoken: ['dropship', 'dropship machine', 'dropshipping'],
    tab: 'dropship', worker: 'worker/dropship.ts',
    status: ['products', 'orders'],
    readOnly: 'it is bookkeeping only; nothing is sent to a marketplace from it',
    run: [], gated: [],
  },
  {
    id: 'station', name: 'Station (the floor)', spoken: ['station', 'the floor', 'floor', 'belts', 'the station', 'my bots', 'bots making money'],
    tab: 'station', worker: 'worker/station/*.ts',
    status: ['MACHINE RUNNING', 'MACHINE STOPPED', 'SENDER', 'LEDGER'],
    run: [
      C({ label: 'FIND + RUN TO REVIEW', selector: 'station.js:626', ghost: 'station-find-run', does: 'finds work and runs it up to the review gate' }),
      C({ label: 'RUN A BATCH → GATE', selector: 'station.js:617', ghost: 'station-run-batch', does: 'runs a batch up to the gate' }),
    ],
    gated: [C({ label: 'APPROVE THESE EXACT BYTES*', selector: 'approveButtonName (worker/station/engine.ts:204)', does: 'releases one reviewed batch to the sender', perItem: true })],
  },
  {
    id: 'bots', name: 'Bots', spoken: ['bots', 'bot machine', 'solomon bots', 'my bot'],
    tab: 'bots', worker: 'worker/bots*.ts',
    status: ['scheduled', 'last run'],
    run: [C({ label: 'Run now', selector: 'bots.js', does: 'runs one bot in Solomon\'s sandbox', handsBlocked: 'every bot card has its own "Run now"' })],
    gated: [C({ label: 'Switch on', selector: 'bots.js', does: 'schedules a bot to run on its own', arm2: true, perItem: true })],
  },
  {
    id: 'trading', name: 'Copy Trader (paper)', spoken: ['trading bot', 'trading', 'copy trader', 'crypto bot', 'crypto', 'stocks bot', 'trader'],
    tab: 'station', worker: 'worker/station/copy-desk.ts, broker.ts',
    status: ['PAPER', 'Copy Trader', 'equity', 'P&L'],
    readOnly: 'it is paper only: fills are simulated and the CRM has no live-order control, so Ghost only reads it',
    run: [], gated: [],
  },
  {
    id: 'forge', name: 'Forge (sites)', spoken: ['forge', 'site machine', 'website machine'],
    tab: 'forge', worker: 'worker/forge*.ts',
    status: ['preview', 'deploy'],
    run: [],
    gated: [C({ label: 'Request deploy (draft)', selector: '#forge-deploy', does: 'stages a deploy request', arm2: true, perItem: true })],
  },
]);

const norm = (s: unknown): string => String(s ?? '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9/ ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** The machine a spoken phrase names ("my deal machine", "the content machine"), or null. Pure. */
export function findCrmMachine(spoken: string): CrmMachine | null {
  const key = norm(spoken).replace(/^(?:my|the|our)\s+/, '').trim();
  if (!key) return null;
  for (const m of CRM_MACHINES) if (m.spoken.includes(key)) return m;
  const bare = key.replace(/\s+(?:machine|machines|engine|bot)$/, '').trim();
  for (const m of CRM_MACHINES) if (m.spoken.some((s) => s.replace(/\s+(?:machine|machines|engine|bot)$/, '') === bare)) return m;
  return null;
}

/** The run controls Ghost may press for this machine (internal, hands-pressable). */
export function pressableRuns(m: CrmMachine): CrmControl[] {
  return m.run.filter((c) => !c.handsBlocked && !c.attest && !c.arm2);
}

/** The batch controls the morning "send all" may press, one per yes (never attest, never hands-blocked). */
export function morningBatchControls(m: CrmMachine): CrmControl[] {
  return m.gated.filter((c) => c.batch && !c.attest && !c.handsBlocked);
}

/** Words that mark a press as outbound or money: never part of a night's run, whatever a table says. */
export const OUTBOUND_WORDS = /\b(?:send|sends|sending|publish|post|posted|approve|approved|list(?:ing)? on|order|buy|pay|purchase|trade|transmit|submit|deploy|go live|start 24\/7|switch on|arm|wire|refund|checkout|charge)\b/i;

/** One line per machine (the catalog, said plainly). */
export function catalogLines(): string[] {
  return CRM_MACHINES.map((m) => {
    const runs = m.run.map((c) => `${c.label}${c.handsBlocked ? ' (held: ' + c.handsBlocked + ')' : ''}${c.skipIf ? ' (held if ' + c.skipIf.why + ')' : ''}`).join(', ') || (m.readOnly ? `read only: ${m.readOnly}` : 'none');
    const gates = m.gated.map((c) => `${c.label.replace(/\*$/, '…')}${c.batch ? ' [batch]' : ''}${c.perItem ? ' [per item]' : ''}${c.arm2 ? ' [two-tap]' : ''}${c.attest ? ' [your attestation]' : ''}${c.handsBlocked ? ' [held: ' + c.handsBlocked + ']' : ''}`).join(', ') || 'none';
    return `${m.name} — tab #${m.tab}${m.viaTab ? ` (via #${m.viaTab})` : ''}; read: ${m.status.slice(0, 4).join(', ')}; run: ${runs}; gated: ${gates}`;
  });
}
