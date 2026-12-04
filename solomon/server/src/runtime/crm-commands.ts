// CRM COMMANDS — the rest of what the operator says about their CRM, beyond "list my leads".
//
// Reads:  "how's my pipeline?" · "show me my revenue funnel" · "what should I do next to make money?"
//         "give me a situation report" · "pull up the Valley Titans deal"
// Writes: "mark Pizza Studio as a customer" · "add a note to Valley Titans: wants a roster page"
//         "move Valley Titans to proposal" · "mark the Quik Burrito deal as won"
//
// Pure: recognisers + formatters only. The CRM calls live in ronin-crm-mcp.ts and the propose →
// confirm → ledger flow in route-dispatch.ts planCrm. Every recogniser needs a CRM cue (a record
// noun, "in my CRM", a pipeline stage, or a status word) so "pull up the weather" never lands here.

import { RONIN_CONTACT_STATUSES, stageName, type RoninContactDetail, type RoninContactStatus, type RoninSituation, type RoninContact } from './ronin-crm-mcp.js';

export const PIPELINE_STAGES = ['new', 'qualified', 'scoped', 'proposal', 'won', 'lost'] as const;
export type PipelineStage = typeof PIPELINE_STAGES[number];

export type CrmCommand =
  | { kind: 'pipeline' }
  | { kind: 'revenue-brief' }
  | { kind: 'contact'; name: string }
  | { kind: 'set-status'; name: string; status: RoninContactStatus }
  | { kind: 'move-deal'; name: string; stage: PipelineStage }
  | { kind: 'note'; name: string; body: string };

const RECORD_NOUN = '(?:lead|deal|contact|account|client|customer|record|file|prospect)';
const STAGE = '(new|qualified|scoped|proposal|won|lost)';
const STATUS = '(lead|active|customer|client|archived|archive)';

/** Trim the article/possessive noise off a spoken record name ("the Valley Titans's" → "Valley Titans"). */
function cleanName(raw: string): string {
  return String(raw || '')
    .replace(/^(?:the|my|our|a|an)\s+/i, '')
    .replace(/(?:'s|’s|')$/i, '')
    .replace(new RegExp(`\\s+${RECORD_NOUN}$`, 'i'), '')
    .replace(/[?.!,]+$/, '')
    .trim();
}

// The operator's OWN pipeline — "what is a sales pipeline?" is a definition, not a read. The CRM may be named in
// between ("what's in my Ronin CRM pipeline today" missed and got "I didn't catch a CRM action", sbench 2026-10-05).
const PIPELINE_Q = /\b(?:situation\s+report|sitrep|crm\s+(?:summary|status|snapshot|report|overview)|unread\s+replies)\b|\b(?:my|our)\s+(?:(?:[\w&'’.-]+\s+){0,2}crm\s+)?(?:sales\s+)?(?:pipeline|deal\s*flow|deals)\b|\bhow'?s\s+the\s+pipeline\b|\bhow\s+many\s+deals\s+(?:do|have|did)\s+(?:i|we)\b/i;
const PIPELINE_WRITE = /\b(?:add|create|delete|remove|move|advance|push|update|change|build|clear)\b/i;
// A read-only commercial brief, grounded in situation_report. Keep this narrower than generic
// business-advice questions so Solomon only claims live CRM evidence when the operator asks about
// their own funnel/revenue/next sales action.
const REVENUE_BRIEF_Q = /\b(?:my|our|the)\s+(?:revenue|sales)\s+(?:brief|dashboard|report|funnel|snapshot|numbers)\b|\b(?:show|give|read)\s+(?:me\s+)?(?:my|our|the)\s+(?:revenue|sales)\s+(?:brief|dashboard|report|funnel|snapshot|numbers)\b|\bwhat(?:['’]?s|\s+is)\s+(?:my|our|the)\s+next\s+(?:best\s+)?(?:revenue|sales)\s+(?:action|move|step)\b|\bwhat\s+should\s+(?:i|we)\s+do\s+next\s+to\s+(?:make\s+money|close\s+(?:a\s+)?deal|grow\s+revenue)\b/i;
// "the revenue report for Nvidia" / "the sales numbers of Costco" name someone else's business — that is a
// research question, never the operator's own CRM. Time frames ("for this week", "for Q3") stay on the brief.
const REVENUE_OTHER_SUBJECT = /\b(?:revenue|sales)\s+(?:brief|dashboard|report|funnel|snapshot|numbers)\s+(?:for|of|at|from|on)\s+(?!(?:my|our|me|us|today|yesterday|this|last|next|q[1-4]|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*|the\s+(?:day|week|month|quarter|year))\b)\S/i;

export function parseCrmCommand(text: string): CrmCommand | null {
  const t = String(text || '').trim();
  if (!t) return null;

  // WRITES first — they are the most specific shapes.
  // A deal to a pipeline stage: "move Valley Titans to proposal", "mark the Quik Burrito deal as won".
  let m = new RegExp(`\\b(?:move|advance|push|bump|put)\\s+(.+?)\\s+(?:in)?to\\s+(?:the\\s+)?${STAGE}(?:\\s+stage)?\\b`, 'i').exec(t)
    ?? new RegExp(`\\b(?:mark|set)\\s+(.+?)\\s+(?:as|to)\\s+${'(won|lost)'}\\b`, 'i').exec(t);
  if (m) { const name = cleanName(m[1]!); if (name) return { kind: 'move-deal', name, stage: m[2]!.toLowerCase() as PipelineStage }; }

  // A contact's status: "mark Pizza Studio as a customer", "set Quik Burrito to active".
  m = new RegExp(`\\b(?:mark|set|change|make|flag)\\s+(.+?)\\s+(?:as|to)\\s+(?:an?\\s+)?${STATUS}\\b`, 'i').exec(t);
  if (m) {
    const name = cleanName(m[1]!);
    const said = m[2]!.toLowerCase();
    const status = (said === 'client' ? 'customer' : said === 'archive' ? 'archived' : said) as RoninContactStatus;
    if (name && RONIN_CONTACT_STATUSES.includes(status)) return { kind: 'set-status', name, status };
  }

  // A note: "add a note to Valley Titans: wants a roster page", "note for Pizza Studio — call back Friday".
  m = /\b(?:add|log|put|leave|drop|write)\s+(?:a\s+)?note\s+(?:to|on|for|in)\s+(.+?)\s*(?::|—|–|\s-\s|\bsaying\b|\bthat\s+says\b)\s*(.+)$/i.exec(t)
    ?? /^\s*note\s+(?:for|on|to)\s+(.+?)\s*(?::|—|–|\s-\s)\s*(.+)$/i.exec(t);
  if (m) { const name = cleanName(m[1]!.replace(/\s+(?:in|on)\s+(?:my|the)\s+crm$/i, '')); const body = m[2]!.trim(); if (name && body) return { kind: 'note', name, body }; }

  // READS.
  // "my next revenue move" uses move as a noun — it must not trip the write veto.
  if (REVENUE_BRIEF_Q.test(t) && !REVENUE_OTHER_SUBJECT.test(t) && !PIPELINE_WRITE.test(t.replace(/\bnext\s+(?:best\s+)?(?:revenue|sales)\s+move\b/gi, ''))) return { kind: 'revenue-brief' };
  if (PIPELINE_Q.test(t) && !PIPELINE_WRITE.test(t)) return { kind: 'pipeline' };

  m = new RegExp(`\\b(?:pull\\s+up|look\\s+up|open|show\\s+me|find|check\\s+on|what'?s\\s+going\\s+on\\s+with|what'?s\\s+(?:new|happening)\\s+with|what'?s\\s+the\\s+(?:status|latest|story)\\s+(?:of|on|with))\\s+(?:the\\s+|my\\s+|our\\s+)?(.+?)\\s+${RECORD_NOUN}s?\\b`, 'i').exec(t)
    ?? /\b(?:pull\s+up|look\s+up|find|open|show\s+me|check)\s+(.+?)\s+(?:in|from|on)\s+(?:my|the)\s+crm\b/i.exec(t)
    ?? new RegExp(`\\b(?:tell\\s+me\\s+about|what\\s+do\\s+(?:i|we)\\s+(?:have|know)\\s+(?:on|about))\\s+(?:my|our|the)\\s+${RECORD_NOUN}\\s+(.+?)[?.!]*$`, 'i').exec(t);
  if (m) { const name = cleanName(m[1]!); if (name && !/^(?:the|a|an|my|our|this|that|leads?|customers?|clients?|contacts?|deals?|pipeline)$/i.test(name)) return { kind: 'contact', name }; }

  return null;
}

export function isCrmCommand(text: string): boolean { return parseCrmCommand(text) !== null; }

// ── Formatting ────────────────────────────────────────────────────────────────

const usd = (cents: number) => `$${(Math.round(Number(cents) || 0) / 100).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
function day(unixSeconds: number | null | undefined): string {
  if (!unixSeconds) return 'no date';
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(new Date(Number(unixSeconds) * 1000));
}

export function formatSituation(s: RoninSituation, label: string): string {
  const open = s.pipeline.filter((p) => !/^(won|lost)$/i.test(p.name));
  const openDeals = open.reduce((n, p) => n + Number(p.n || 0), 0);
  const openValue = open.reduce((n, p) => n + Number(p.value_cents || 0), 0);
  const stages = s.pipeline.filter((p) => Number(p.n) > 0).map((p) => `${p.name} ${p.n} (${usd(p.value_cents)})`);
  const contacts = s.contacts_by_status.map((c) => `${c.n} ${c.status}`).join(', ') || 'none';
  const meetings = s.meetings_by_status.map((m) => `${m.n} ${m.status}`).join(', ') || 'none';
  return [
    `From ${label}: ${openDeals} open deal${openDeals === 1 ? '' : 's'} worth ${usd(openValue)}${stages.length ? ` — ${stages.join(', ')}` : ''}.`,
    `Contacts: ${contacts}. Meetings: ${meetings}.`,
    `${s.unread_replies} unread repl${s.unread_replies === 1 ? 'y' : 'ies'}, ${s.active_campaigns} active campaign${s.active_campaigns === 1 ? '' : 's'}, ${usd(s.revenue_received_cents)} received.`,
    `Autopilot is ${s.autopilot?.enabled ? 'on' : 'off'}.`,
  ].join(' ');
}

export interface RevenueBrief {
  headline: string;
  funnel: string;
  nextAction: string;
  gaps: string;
}

const countFor = (rows: Array<{ status?: string; name?: string; n: number }>, key: string) =>
  rows.filter((row) => String(row.status ?? row.name ?? '').toLowerCase() === key).reduce((sum, row) => sum + Number(row.n || 0), 0);
const pct = (part: number, whole: number) => whole > 0 ? `${Math.round((part / whole) * 100)}%` : 'not measurable';

/**
 * Commercial interpretation of the CRM's existing situation report. This deliberately calls the
 * contact ratio a "current mix", not a conversion rate: statuses are a snapshot, not cohort history.
 * Likewise, won/lost close rate is only emitted when at least one decided outcome exists.
 */
export function buildRevenueBrief(s: RoninSituation): RevenueBrief {
  const leads = countFor(s.contacts_by_status, 'lead');
  const active = countFor(s.contacts_by_status, 'active');
  const customers = countFor(s.contacts_by_status, 'customer');
  const archived = countFor(s.contacts_by_status, 'archived');
  const lifecycle = leads + active + customers;
  const open = s.pipeline.filter((row) => !/^(won|lost)$/i.test(row.name));
  const openDeals = open.reduce((sum, row) => sum + Number(row.n || 0), 0);
  const openValue = open.reduce((sum, row) => sum + Number(row.value_cents || 0), 0);
  const proposals = countFor(s.pipeline, 'proposal');
  const won = countFor(s.pipeline, 'won');
  const lost = countFor(s.pipeline, 'lost');
  const scheduled = countFor(s.meetings_by_status, 'scheduled');
  const proposedMeetings = countFor(s.meetings_by_status, 'proposed');
  const outcomeRate = won + lost > 0 ? ` Historical deal close rate: ${pct(won, won + lost)} (${won} won / ${won + lost} decided).` : '';

  let nextAction: string;
  if (Number(s.unread_replies || 0) > 0) {
    nextAction = `Review the ${s.unread_replies} unread ${s.unread_replies === 1 ? 'reply' : 'replies'} first; they are the closest live buying signals. Draft responses now, but require your explicit approval before sending.`;
  } else if (scheduled > 0 || proposedMeetings > 0) {
    nextAction = `Prepare the ${scheduled + proposedMeetings} live meeting ${scheduled + proposedMeetings === 1 ? 'opportunity' : 'opportunities'} and identify the decision, offer, and next commitment for each. Any external confirmation still requires your approval.`;
  } else if (proposals > 0) {
    nextAction = `Review the ${proposals} ${proposals === 1 ? 'proposal' : 'proposals'} and choose the strongest evidence-backed follow-up. Draft it now; sending still requires your approval.`;
  } else if (active > 0 || leads > 0) {
    nextAction = `Qualify and segment the ${active + leads} non-customer ${active + leads === 1 ? 'contact' : 'contacts'} by fit, intent, and recency, then prepare one narrow offer for the strongest segment. No outbound send is approved by this brief.`;
  } else {
    nextAction = 'There is no live CRM opportunity to rank. Define one narrow offer and capture qualified prospects before authorizing outreach.';
  }

  const gaps = [
    'lead-source and campaign attribution',
    'stage timestamps/cohort history',
    'appointments that became customers',
  ];
  return {
    headline: `${openDeals} open deal${openDeals === 1 ? '' : 's'} worth ${usd(openValue)}; ${usd(s.revenue_received_cents)} received across ${Number(s.payments_received || 0)} payment${Number(s.payments_received || 0) === 1 ? '' : 's'}.`,
    funnel: `Current contact mix: ${leads} lead, ${active} active, ${customers} customer, ${archived} archived; customers are ${pct(customers, lifecycle)} of non-archived lifecycle records. Pipeline: ${openDeals} open, ${proposals} at proposal, ${won} won, ${lost} lost.${outcomeRate}`,
    nextAction,
    gaps: `Not measurable from the current report: ${gaps.join(', ')}. Contact mix is not a historical conversion rate.`,
  };
}

export function formatRevenueBrief(s: RoninSituation, label: string): string {
  const brief = buildRevenueBrief(s);
  return `Revenue brief from ${label}. ${brief.headline} ${brief.funnel} Next best action: ${brief.nextAction} Data gaps: ${brief.gaps}`;
}

export function formatContactDetail(d: RoninContactDetail, label: string): string {
  const c = d.contact;
  const parts = [`${c.name} — ${c.status}${c.source ? `, from ${c.source}` : ''}, added ${day(c.created_at)} (${label}).`];
  if (d.deals.length) parts.push(`Deal${d.deals.length > 1 ? 's' : ''}: ${d.deals.slice(0, 3).map((x) => `"${x.title}" ${usd(x.value_cents)} in ${stageName(x.stage_id)}`).join('; ')}.`);
  else parts.push('No deals.');
  const upcoming = d.meetings.filter((x) => x.status !== 'cancelled').slice(0, 2);
  if (upcoming.length) parts.push(`Meeting${upcoming.length > 1 ? 's' : ''}: ${upcoming.map((x) => `"${x.title}" ${day(x.starts_at)} (${x.status})`).join('; ')}.`);
  if (d.activities.length) {
    const a = d.activities[0]!;
    parts.push(`Last activity: ${a.type} by ${a.actor}, ${day(a.created_at)}${d.activities.length > 1 ? ` (${d.activities.length} total)` : ''}.`);
  }
  return parts.join(' ');
}

export function formatRoninContacts(rows: RoninContact[], noun: 'lead' | 'customer', limit: number, label: string): string {
  if (!rows.length) return `Your ${label} has no ${noun}s yet.`;
  const shown = rows.slice(0, limit);
  const head = shown.length === 1 ? `Your most recent ${noun}, from ${label}:` : `Your ${shown.length} most recent ${noun}s, from ${label}:`;
  return `${head} ${shown.map((c, i) => `${i + 1}. ${c.name} — ${c.status}${c.source ? `, from ${c.source}` : ''}, added ${day(c.created_at)}`).join('; ')}.`;
}

/** When a name matches zero or several contacts, say so — never act on a guess. */
export function formatNameProblem(name: string, matches: RoninContact[], label: string): string {
  if (!matches.length) return `I couldn't find "${name}" in ${label}, and no contact there is a close enough match to be sure. Check the spelling or say the full name.`;
  return `"${name}" matches ${matches.length} contacts in ${label}: ${matches.slice(0, 5).map((c) => `${c.name} (${c.status})`).join(', ')}. Say the exact name.`;
}
