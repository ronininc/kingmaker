// ============================================================
//  muse-council.ts — Solomon conducts the Muse council in the Ronin CRM.
//  Operator, 2026-10-05: "start my daily todos" is that day's permission for Solomon to pursue the outcomes the owner
//  describes, mostly by running the passive-income belts. The desk agents (Muse, Scout, Closer, CFO, Ops) confer on
//  the CRM floor; Solomon conducts. Sends and money stay gated by a SECOND approval command from the owner.
//  The CRM holds the lines (migration 0187 + its council tools); this module only phrases, maps and conducts:
//    • the permission is recorded only after the owner hears the exact sentence and says go ahead (a 'confirm' tool)
//    • the conductor starts only belts the permission names; it never proposes a send or a spend on its own
//    • "approve the next send" reads the owner the exact statement and runs it only on his verified go-ahead
// ============================================================

import type { RoninCrm } from './ronin-crm-mcp.js';

// ── the three spoken orders ──────────────────────────────────────────────────
const DAILY_TODOS = /\b(?:start|run|kick\s*off|begin|do|work)\s+(?:on\s+)?(?:my|today'?s|the)\s+(?:daily\s+)?(?:to-?\s?dos?|to-?do\s+list|todo\s+list)\b/i;
const COUNCIL_APPROVE = /\b(?:approve|green[-\s]?light|sign\s+off\s+on)\s+(?:the\s+)?(?:next\s+|first\s+)?(?:council(?:'s)?\s+)?(?:send|spend|money\s+step|proposal|council\s+item|one\s+waiting|item\s+waiting|what(?:'s|\s+is)\s+waiting)\b/i;
const COUNCIL_STOP = /\b(?:stop|cancel|withdraw|revoke|end|pause)\s+(?:my\s+|today'?s\s+|the\s+)?(?:daily\s+)?(?:to-?\s?dos?|to-?do\s+list|permission|council)\b/i;

export const isDailyTodosOrder = (t: string) => DAILY_TODOS.test(t) && !COUNCIL_STOP.test(t);
export const isCouncilApprove = (t: string) => COUNCIL_APPROVE.test(t);
export const isCouncilStop = (t: string) => COUNCIL_STOP.test(t);

/** The outcomes the owner described after the order: "start my daily todos: list two packs, and keep the store stocked". */
export function parseDailyTodos(text: string): { outcomes: string[] } | null {
  const t = String(text || '');
  const m = DAILY_TODOS.exec(t);
  if (!m || COUNCIL_STOP.test(t)) return null;
  const rest = t.slice(m.index + m[0].length).replace(/^\s*(?:[:—–,-]|\s(?:so|to|and|which\s+are|they'?re|are))\s*/i, ' ').trim();
  const outcomes = rest
    .split(/\s*(?:;|,|\.\s|\band\s+then\b|\band\b)\s*/i)
    .map((s) => s.replace(/^(?:please|also|then|i\s+want\s+(?:you\s+)?to|i\s+want|we\s+need\s+to|need\s+to)\s+/i, '').replace(/[.!?]+$/, '').trim())
    .filter((s) => s.split(/\s+/).length >= 2 && s.length >= 6)
    .slice(0, 12);
  return { outcomes };
}

// ── outcomes → the passive/recurring belts that serve them ────────────────────
// Only belts the CRM lets a daily permission cover (passive or recurring, no money stage). The CRM re-checks.
const BELT_CUES: Array<[string, RegExp]> = [
  ['asset-packs', /\b(?:icon|asset|sprite|game[-\s]?asset)s?\b|\bpacks?\b/i],
  ['store', /\b(?:store|shop|listing|listings|stock(?:ed)?|sell\s+(?:the\s+)?packs?)\b/i],
  ['affiliate', /\b(?:auto[-\s]?blog|blog|articles?|posts?\s+on\s+the\s+blog|seo\s+posts?)\b/i],
  ['content-studio', /\b(?:content\s+studio|instagram|tiktok|reels?|social\s+posts?|social)\b/i],
  ['newsletter', /\b(?:newsletter|dispatch|subscribers?)\b/i],
  ['pod', /\b(?:print[-\s]on[-\s]demand|pod|t-?shirts?|merch|mugs?|posters?)\b/i],
  ['crm-factory', /\b(?:inbound|new\s+clients?|onboard(?:ing)?|crm\s+factory|memberships?)\b/i],
];
export function beltsForOutcomes(outcomes: string[]): string[] {
  const text = outcomes.join(' ');
  return BELT_CUES.filter(([, rx]) => rx.test(text)).map(([b]) => b);
}

// ── CRM shapes (only the fields Solomon reads) ───────────────────────────────
export interface GrantPreview { day: string; statement: string; statement_sha: string; belts: string[]; refused_belts: Array<{ belt_id: string; why: string }>; grantable_belts: string[] }
interface Proposal { id: string; agent: string; summary: string; status: string; action_class: string; owner_statement?: string; owner_statement_sha?: string; net_cents: number }
interface Board { day: string; grant: { outcomes: string[]; belts: string[] } | null; session: { id: string } | null; proposals: Proposal[]; waiting_for_owner: number;
  realized_by_belt: Record<string, { revenue_cents: number; cost_cents: number; net_cents: number; lines: number }> }
interface BeltRow { id: string; name: string; run: { state: 'on' | 'off' | 'paused'; why: string } }
const dollars = (c: number) => `${c < 0 ? '-' : ''}$${(Math.abs(c) / 100).toFixed(2)}`;

export const previewGrant = (ronin: RoninCrm, outcomes: string[]) =>
  ronin.callTool<GrantPreview>('council_grant_preview', { outcomes, belts: beltsForOutcomes(outcomes) });

/** The waiting proposal the owner will hear next (sends and money first, then anything else waiting on him). */
export async function nextWaiting(ronin: RoninCrm): Promise<Proposal | null> {
  const b = await ronin.callTool<Board>('council_board', { turns: 1 });
  const waiting = (b.proposals || []).filter((p) => p.status === 'awaiting_owner' && p.owner_statement_sha);
  const rank = (p: Proposal) => (p.action_class === 'money' ? 0 : p.action_class === 'send' ? 1 : 2);
  return waiting.sort((a, z) => rank(a) - rank(z))[0] ?? null;
}

// ── the conductor ────────────────────────────────────────────────────────────
export interface ConductReport { session_id: string; started: string[]; already_on: string[]; failed: Array<{ belt: string; why: string }>; waiting_for_owner: number }

/**
 * One pass of the choreography under today's permission: open the council, set the floor, have Ops start every
 * belt the permission names that is not running (Solomon approves each against his spec: named in the permission,
 * net not blocked), have the CFO read each belt's realized ledger aloud, and call Muse to the table. It proposes no
 * send and no spend — those come from the desk agents and wait for the owner. Started belts feed themselves on
 * their own cadence (the Station's sweep), which is what "runs my passive income without me" means here.
 */
export async function conductCouncil(ronin: RoninCrm): Promise<ConductReport> {
  const { session } = await ronin.callTool<{ session: { id: string } }>('council_open', {});
  const sid = session.id;
  const board = await ronin.callTool<Board>('council_board', { turns: 1 });
  const granted = board.grant?.belts ?? [];
  const say = (agent: string, kind: string, body: string, proposal_id?: string) =>
    ronin.callTool('council_say', { session_id: sid, agent, kind, body, ...(proposal_id ? { proposal_id } : {}) });
  await say('solomon', 'note', granted.length
    ? `Ops, start what today's permission names (${granted.join(', ')}). CFO, read me each belt's real numbers. Muse, draft toward the outcomes — sends and publishing go to the owner.`
    : 'No belts are named in today\'s permission. Everything proposed today waits for the owner.');
  const { belts } = await ronin.callTool<{ belts: BeltRow[] }>('station_belts', {});
  const report: ConductReport = { session_id: sid, started: [], already_on: [], failed: [], waiting_for_owner: 0 };
  for (const id of granted) {
    const belt = belts.find((b) => b.id === id);
    if (!belt) { report.failed.push({ belt: id, why: 'not on the Station' }); continue; }
    if (belt.run.state === 'on') { report.already_on.push(belt.name); continue; }
    const { proposal } = await ronin.callTool<{ proposal: { id: string; status: string; net_reason: string } }>('council_propose', {
      session_id: sid, agent: 'ops', action: 'start_belt', belt_id: id, summary: `Start the ${belt.name} belt`,
      rationale: `Named in today's permission. ${belt.run.why}`, revenue_cents: 0, costs: [],
    });
    if (proposal.status !== 'proposed') { report.failed.push({ belt: belt.name, why: proposal.net_reason }); continue; }
    const decided = await ronin.callTool<{ proposal: { status: string; receipt_json?: string } }>('council_decide', {
      proposal_id: proposal.id, verdict: 'approved', reason: 'Named in today\'s permission; starting a belt spends nothing — its money steps stay gates.',
    });
    if (decided.proposal.status === 'executed') report.started.push(belt.name);
    else report.failed.push({ belt: belt.name, why: decided.proposal.status === 'awaiting_owner' ? 'waiting for you' : 'did not start' });
  }
  const after = await ronin.callTool<Board>('council_board', { turns: 1 });
  const lines = granted.map((id) => { const r = after.realized_by_belt?.[id]; return r && r.lines ? `${id} ${dollars(r.net_cents)} net so far` : `${id} has no realized revenue yet`; });
  if (lines.length) await say('cfo', 'note', `Realized, from the ledger: ${lines.join('; ')}.`);
  report.waiting_for_owner = after.waiting_for_owner ?? 0;
  return report;
}

export function formatConduct(r: ConductReport, label: string): string {
  const parts = [`${label}'s council is open.`];
  if (r.started.length) parts.push(`Started: ${r.started.join(', ')}.`);
  if (r.already_on.length) parts.push(`Already running: ${r.already_on.join(', ')}.`);
  if (r.failed.length) parts.push(`Not started: ${r.failed.map((f) => `${f.belt} (${f.why})`).join('; ')}.`);
  parts.push('Those belts feed themselves on their own cadence.');
  parts.push(r.waiting_for_owner ? `${r.waiting_for_owner} waiting on you — say "approve the next send" to hear it.` : 'Nothing is waiting on you. Sends and money still come to you first.');
  return parts.join(' ');
}
