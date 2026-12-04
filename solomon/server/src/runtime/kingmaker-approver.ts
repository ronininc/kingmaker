// KINGMAKER APPROVER — the delegated approval loop on the operator's CRM, plus Kingmaker's Seeker dock and capital
// heartbeat. Robbie (2026-10-09): Kingmaker auto-approves New Bot-vetted live trades and belt actions INSIDE his
// server-enforced caps; anything over a cap, or any outreach to people, stays with him; he hears about problems only.
//
// CONTRACT (ronininc-crm #177, with #173's copy-desk cards read too): on the approver seat (ronin_approver_,
// /mcp/solomon) list_pending_approvals {} → { approver, items[{ id, belt_id, kind, summary, amount_cents, created_at,
// expires_at, status, escalation_reason, delegate_may_approve, gate_hash }], belts[{ caps }] } (or #173's
// { pending[cards], escalated[cards] }); approve_item { id|item_id, reason, relied_on?, gate_hash? }. A 409 means
// nothing was submitted.
//
// WHAT IT APPROVES — every rule must hold, or the item is left alone:
//   · delegate_may_approve === true (the SERVER says it is inside the caps), no escalation_reason, status not
//     escalated/expired, and not past expires_at (with a safety margin);
//   · a trade only when reviewer_vetted AND the card carries the vetting id, sent as relied_on;
//   · a belt gate only when pending, with its 64-hex gate_hash, and inside the caps the server reports for that belt
//     (per action, today's spend, today's count) — a belt the server reports no caps for is not approved;
//   · amount_cents a whole number at or under the LOCAL CEILING (defense in depth; set by the owner in the env at
//     launch, never by this loop, a turn, or the CRM);
//   · nothing that reads as outreach to a person (email, SMS/text, DM, call, cold, newsletter send, publish, TCPA/DNC).
// Every approve carries a concrete reason. A 409 or a failed submit is logged and alerted, and that item is never
// retried by this run. At most SOLOMON_APPROVER_MAX_PER_TICK approvals per pass.
//
// OFF IS SAFE: the loop runs only when (1) an approver token is sealed in its own vault slot AND (2) the owner turned
// approvals on at the owner console (persisted). "Stop approving" / "pause approvals" (voice or terminal, any speaker:
// stopping is always safe) halts it at once, mid-pass included, and it stays off until the owner turns it on again
// at the console. Nothing here can change a cap, the mode, a profile, or who is delegated.
//
// ALERTS (problems only): a 409, a failed submit, an escalation awaiting Robbie, a local refusal of an item the server
// offered, a stale Kronos feed, a token/auth failure, the loop stopping on its own. Each problem is raised once
// (keyed). Kingmaker speaks them when awake and texts the owner's own number. A routine approval raises nothing.
//
// CONTRACT (ronininc-crm #177 reworked on top of #173, 2026-10-09): one shared approver role; a trade is approvable only
// with #173's REQUIRED relied_on (the vetting id), always sent back on approve, and a missing relied_on is never
// approved; a trade also needs #173's money_check_id (the accountant's check), sent back on approve, and is skipped
// (one alert) without it; /mcp/kingmaker is READ-ONLY, so the approver seat approves only through /mcp/solomon (any other endpoint
// approves nothing and stops the loop). Anything past expires_at is skipped. Tool names are configurable
// (SOLOMON_APPROVER_TOOL_LIST, SOLOMON_APPROVER_TOOL_APPROVE) in case the final names shift.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { McpToolCallResult, McpToolDescriptor } from './generic-mcp-connector.js';
import {
  capitalHeartbeatUrl, seekerDockUrl, seekerUndockUrl, sealedSeatOrigin, seatOrigin,
  RONIN_SEAT_ORIGIN, RONIN_SEATS, isSeatConfigured, onSeatChanged, seatCaller, seatCallerAt, seatHttp, seatServerUrl, seatSource,
} from './ronin-seats.js';
import { logger } from '../utils/logging.js';

// ── Config (read once at start from the owner's launch env; nothing writes it) ───────────────────────────────────────

/** The CRM tool names the loop calls (configurable in case the final names shift; the loop never rejects anything). */
export interface ApproverToolNames { list: string; approve: string }
export const DEFAULT_APPROVER_TOOLS: ApproverToolNames = Object.freeze({ list: 'list_pending_approvals', approve: 'approve_item' });
const TOOL_NAME = /^[a-z][a-z0-9_]{2,63}$/;
/** SOLOMON_APPROVER_TOOL_LIST / SOLOMON_APPROVER_TOOL_APPROVE; anything that is not a plain tool name keeps the default. */
export function approverToolNames(env: NodeJS.ProcessEnv = process.env): ApproverToolNames {
  const pick = (v: string | undefined, dflt: string) => { const t = String(v ?? '').trim(); return TOOL_NAME.test(t) ? t : dflt; };
  return { list: pick(env.SOLOMON_APPROVER_TOOL_LIST, DEFAULT_APPROVER_TOOLS.list), approve: pick(env.SOLOMON_APPROVER_TOOL_APPROVE, DEFAULT_APPROVER_TOOLS.approve) };
}
export interface ApproverConfig { intervalMs: number; ceilingCents: number; maxPerTick: number; expiryMarginS: number; heartbeatMs: number; tools?: ApproverToolNames }

const intEnv = (v: string | undefined, dflt: number, min: number, max: number): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.max(Math.floor(n), min), max) : dflt;
};

/** Defaults: a pass every 4 minutes (clamped 1–15), a $20 local ceiling (clamped to $100, the CRM's hard per-action max), 5 approvals a pass. */
export function approverConfig(env: NodeJS.ProcessEnv = process.env): ApproverConfig {
  return {
    intervalMs: intEnv(env.SOLOMON_APPROVER_INTERVAL_MS, 240_000, 60_000, 900_000),
    ceilingCents: intEnv(env.SOLOMON_APPROVER_LOCAL_CEILING_CENTS, 2_000, 1, 10_000),
    maxPerTick: intEnv(env.SOLOMON_APPROVER_MAX_PER_TICK, 5, 1, 20),
    expiryMarginS: intEnv(env.SOLOMON_APPROVER_EXPIRY_MARGIN_S, 30, 5, 300),
    heartbeatMs: intEnv(env.SOLOMON_CAPITAL_HEARTBEAT_MS, 300_000, 60_000, 600_000),
    tools: approverToolNames(env),
  };
}

// ── The list, normalized ─────────────────────────────────────────────────────────────────────────────────────────────

export interface ApprovalItem {
  id: string;
  kind: 'belt' | 'trade' | 'unknown';
  beltId: string | null;
  summary: string;
  amountCents: number | null;
  createdAt: number | null;
  expiresAt: number | null;
  status: string;
  escalationReason: string | null;
  delegateMayApprove: boolean | null;
  gateHash: string | null;
  /** A trade's reviewer vetting id (the card's relied_on), or null. */
  vettingId: string | null;
  /** #173: the accountant's money check (within caps, expected gain beats fees, daily loss limit not hit). Trades only. */
  moneyCheckId: string | null;
}
export interface BeltCaps { id: string; dailySpendCents: number; spentTodayCents: number; perActionCents: number; dailyActions: number; actionsToday: number }

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null);
const unixS = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v > 1e12 ? Math.floor(v / 1000) : Math.floor(v);
  if (typeof v === 'string' && v.trim()) { const t = Date.parse(v); return Number.isFinite(t) ? Math.floor(t / 1000) : null; }
  return null;
};

function fromDelegateRow(x: Record<string, unknown>): ApprovalItem | null {
  const id = str(x.id) ?? str(x.item_id);
  if (!id) return null;
  const kind = x.kind === 'belt' ? 'belt' : x.kind === 'trade' || x.kind === 'copy_desk_trade' ? 'trade' : 'unknown';
  return {
    id, kind, beltId: str(x.belt_id) ?? (kind === 'trade' ? 'copy-desk' : null), summary: str(x.summary) ?? '',
    amountCents: int(x.amount_cents), createdAt: unixS(x.created_at), expiresAt: x.expires_at === null ? null : unixS(x.expires_at),
    status: str(x.status) ?? 'unknown', escalationReason: str(x.escalation_reason),
    delegateMayApprove: typeof x.delegate_may_approve === 'boolean' ? x.delegate_may_approve : null,
    // #173's shape: relied_on IS the vetting id, required for a trade. No other field stands in for it.
    gateHash: str(x.gate_hash), vettingId: str(x.relied_on), moneyCheckId: str(x.money_check_id),
  };
}

/** #173's copy-desk card: { kind: copy_desk_trade, item_id, status, symbol, side, notional_usd, expires_at, relied_on }. */
function fromDeskCard(x: Record<string, unknown>, escalated: boolean): ApprovalItem | null {
  const id = str(x.item_id) ?? str(x.id);
  if (!id) return null;
  const usd = typeof x.notional_usd === 'number' && Number.isFinite(x.notional_usd) ? x.notional_usd : null;
  const summary = [str(x.side), str(x.symbol)].filter(Boolean).join(' ') || 'copy-desk trade';
  return {
    id, kind: 'trade', beltId: 'copy-desk', summary,
    amountCents: int(x.amount_cents) ?? (usd === null ? null : Math.round(usd * 100)), createdAt: unixS(x.created_at), expiresAt: unixS(x.expires_at),
    status: escalated ? 'escalated' : str(x.status) ?? 'unknown', escalationReason: escalated ? str(x.escalation_reason) ?? 'sent back to the owner' : str(x.escalation_reason),
    delegateMayApprove: typeof x.delegate_may_approve === 'boolean' ? x.delegate_may_approve : null,
    gateHash: null, vettingId: str(x.relied_on), moneyCheckId: str(x.money_check_id),
  };
}

/** Either contract (or both at once) → items + the server's belt caps. Unknown rows are dropped, never guessed. */
export function normalizePending(raw: unknown): { items: ApprovalItem[]; belts: Map<string, BeltCaps> } {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const byId = new Map<string, ApprovalItem>();
  const rows = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);
  for (const x of rows(r.items)) { const it = fromDelegateRow(x); if (it) byId.set(it.id, it); }
  for (const [list, escalated] of [[r.pending, false], [r.escalated, true]] as const) {
    for (const x of rows(list)) {
      const card = fromDeskCard(x, escalated);
      if (!card) continue;
      const known = byId.get(card.id);
      if (!known) { byId.set(card.id, card); continue; }
      // The delegate row is the authority on may-approve/status; the card adds the vetting id, and an escalation wins.
      if (!known.vettingId && card.vettingId) known.vettingId = card.vettingId;
      if (!known.moneyCheckId && card.moneyCheckId) known.moneyCheckId = card.moneyCheckId;
      if (escalated) { known.status = 'escalated'; known.escalationReason = known.escalationReason ?? card.escalationReason; }
    }
  }
  const belts = new Map<string, BeltCaps>();
  for (const b of rows(r.belts)) {
    const id = str(b.id);
    const caps = [b.daily_spend_cents, b.spent_today_cents, b.per_action_cents, b.daily_actions, b.actions_today].map(int);
    if (!id || caps.some((c) => c === null)) continue;
    const [dailySpendCents, spentTodayCents, perActionCents, dailyActions, actionsToday] = caps as number[];
    belts.set(id, { id, dailySpendCents, spentTodayCents, perActionCents, dailyActions, actionsToday });
  }
  return { items: [...byId.values()], belts };
}

// ── The decision (pure) ──────────────────────────────────────────────────────────────────────────────────────────────

/** Outreach to a person: always the owner's, whatever the server says. */
export const OUTREACH = /\b(?:e-?mail(?:s|ing|ed)?|sms|texts?|texting|dms?|direct\s+messages?|messag(?:e|es|ing)\s+(?:to|the|a|leads?|customers?|contacts?|people)|call(?:s|ing)?\s+(?:to|the|a|leads?|customers?|contacts?|people)|cold|outreach|outbound|newsletter\s+(?:send|blast)|send(?:s|ing)?\s+(?:the\s+)?newsletter|blast|publish(?:es|ing|ed)?|post(?:s|ing)?\s+to|tcpa|dnc|robocall|voicemail|whatsapp|linkedin\s+(?:message|invite)|follow[-\s]?ups?\s+to)\b/i;

export type Decision =
  | { action: 'approve'; reason: string; reliedOn: string | null; moneyCheckId: string | null; gateHash: string | null }
  | { action: 'skip'; why: string; alert: null | { kind: AlertKind; line: string } };

const usd = (c: number) => `$${(c / 100).toFixed(2)}`;

export function decideItem(item: ApprovalItem, ctx: { nowS: number; ceilingCents: number; expiryMarginS: number; belts: Map<string, BeltCaps> }): Decision {
  const skip = (why: string, alert: { kind: AlertKind; line: string } | null = null): Decision => ({ action: 'skip', why, alert });
  const label = `${item.kind === 'trade' ? 'Trade' : 'Belt item'} "${item.summary.slice(0, 80) || item.id}"`;
  if (item.status === 'escalated' || item.escalationReason) {
    return skip('escalated', { kind: 'escalation', line: `${label} is waiting for you in the CRM: ${(item.escalationReason ?? 'escalated').slice(0, 160)}.` });
  }
  if (item.status === 'expired') return skip('expired');
  if (item.expiresAt !== null && item.expiresAt <= ctx.nowS + ctx.expiryMarginS) return skip('expired or about to');
  if (item.delegateMayApprove === null && item.kind === 'trade' && item.status === 'reviewer_vetted') {
    return skip('no delegate_may_approve', { kind: 'contract', line: `I did not approve ${label}: the CRM did not say whether it is delegated to me (no delegate_may_approve). It is waiting for you.` });
  }
  if (item.delegateMayApprove !== true) return skip(item.delegateMayApprove === false ? 'the server does not delegate it' : 'no delegate_may_approve');
  if (item.kind !== 'belt' && item.kind !== 'trade') return skip('unknown kind');
  if (OUTREACH.test(`${item.summary} ${item.beltId ?? ''}`)) {
    return skip('outreach', { kind: 'local_refusal', line: `I did not approve ${label}: it reads as outreach to people, which stays yours.` });
  }
  if (item.amountCents === null || item.amountCents < 0) {
    return skip('no amount', { kind: 'local_refusal', line: `I did not approve ${label}: it carries no amount I can check.` });
  }
  if (item.amountCents > ctx.ceilingCents) {
    return skip('over the local ceiling', { kind: 'local_refusal', line: `I did not approve ${label}: ${usd(item.amountCents)} is over my local ceiling of ${usd(ctx.ceilingCents)}. It is waiting for you.` });
  }
  if (item.kind === 'trade') {
    if (item.status !== 'reviewer_vetted') return skip('trade not vetted');
    // #173: a live trade needs BOTH New Bot's vetting (relied_on) and the accountant's money check (money_check_id). Either
    // missing: skip (no approve, no reject), one alert for the item. No other field stands in for either.
    if (!item.vettingId || !item.moneyCheckId) {
      const missing = [!item.vettingId && "New Bot's vetting (relied_on)", !item.moneyCheckId && "the accountant's money check (money_check_id)"].filter(Boolean).join(' and ');
      return skip(!item.vettingId && !item.moneyCheckId ? 'no vetting id or money check' : !item.vettingId ? 'no vetting id' : 'no money check', { kind: 'contract', line: `I did not approve ${label}: the CRM did not send ${missing}. It is waiting for you.` });
    }
    if (item.expiresAt === null) return skip('trade without an expiry', { kind: 'contract', line: `I did not approve ${label}: a vetted trade came with no expiry.` });
    const left = item.expiresAt - ctx.nowS;
    return {
      action: 'approve', reliedOn: item.vettingId, moneyCheckId: item.moneyCheckId, gateHash: null,
      reason: `New Bot vetted it (vetting ${item.vettingId.slice(0, 40)}); the accountant's money check passed (${item.moneyCheckId.slice(0, 40)}); ${usd(item.amountCents)} is inside my local ceiling of ${usd(ctx.ceilingCents)}; ${left}s left on the vetted window; the desk re-checks its guards and the live quote at approval.`,
    };
  }
  if (item.status !== 'pending') return skip(`belt item ${item.status}`);
  if (!item.gateHash || !/^[a-f0-9]{64}$/.test(item.gateHash)) return skip('no gate hash', { kind: 'contract', line: `I did not approve ${label}: it came without a valid gate hash.` });
  const caps = item.beltId ? ctx.belts.get(item.beltId) : undefined;
  if (!caps) return skip('no caps for this belt', { kind: 'contract', line: `I did not approve ${label}: the CRM reported no caps for its belt, so I cannot check them.` });
  if (item.amountCents > caps.perActionCents || caps.spentTodayCents + item.amountCents > caps.dailySpendCents || caps.actionsToday >= caps.dailyActions) {
    return skip('over a server cap', { kind: 'escalation', line: `${label} would go over the caps you set for ${caps.id}. It is waiting for you.` });
  }
  return {
    action: 'approve', reliedOn: null, moneyCheckId: null, gateHash: item.gateHash,
    reason: `Inside the caps you set for ${caps.id}: ${usd(item.amountCents)} of ${usd(caps.perActionCents)} per action, ${usd(caps.spentTodayCents)} of ${usd(caps.dailySpendCents)} spent today, ${caps.actionsToday} of ${caps.dailyActions} actions; under my local ceiling of ${usd(ctx.ceilingCents)}; gate ${item.gateHash.slice(0, 12)}.`,
  };
}

/** Which id field the CRM's approve_item schema takes (#177: id; #173: item_id). Null = neither: approve nothing. */
export function approveIdField(tools: McpToolDescriptor[], approveTool: string = DEFAULT_APPROVER_TOOLS.approve): 'id' | 'item_id' | null {
  const t = tools.find((x) => x.name === approveTool);
  const props = (t?.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties ?? {};
  if ('id' in props) return 'id';
  if ('item_id' in props) return 'item_id';
  return null;
}

export function approveArgs(item: ApprovalItem, d: Extract<Decision, { action: 'approve' }>, idField: 'id' | 'item_id'): Record<string, unknown> {
  return { [idField]: item.id, reason: d.reason.slice(0, 500), ...(item.kind === 'trade' && d.reliedOn ? { relied_on: d.reliedOn } : {}), ...(item.kind === 'trade' && d.moneyCheckId ? { money_check_id: d.moneyCheckId } : {}), ...(item.kind === 'belt' && d.gateHash ? { gate_hash: d.gateHash } : {}) };
}

/** An MCP call's failure, classed. */
export function classifyCall(call: McpToolCallResult): 'ok' | 'conflict' | 'auth' | 'failed' {
  const r = call.result as { isError?: boolean; content?: Array<{ type?: string; text?: string }> } | undefined;
  const text = `${call.error ?? ''} ${r?.content?.map((c) => c?.text ?? '').join(' ') ?? ''}`;
  if (call.ok && !call.isError && r?.isError !== true) return 'ok';
  if (/MCP_HTTP_40[13]\b|\b401\b|\b403\b|unauthori[sz]ed|forbidden|invalid token|token (?:revoked|expired)|missing scope/i.test(text)) return 'auth';
  if (/MCP_HTTP_409\b|\b409\b|nothing was submitted|conflict/i.test(text)) return 'conflict';
  return 'failed';
}
const callText = (call: McpToolCallResult): string => {
  const r = call.result as { content?: Array<{ text?: string }> } | undefined;
  return String(r?.content?.map((c) => c?.text ?? '').join(' ') || call.error || '').replace(/ronin_[a-z]+_[0-9a-f]{8,}/gi, '[token]').replace(/\s+/g, ' ').trim().slice(0, 200);
};

// ── Alerts ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export type AlertKind = 'conflict_409' | 'submit_failed' | 'escalation' | 'local_refusal' | 'contract' | 'kronos_stale' | 'auth_failure' | 'loop_stopped' | 'dm_forward_failed';
export interface ApproverAlert { id: string; kind: AlertKind; line: string; at: string }

const alerts: ApproverAlert[] = [];
const raisedKeys = new Set<string>();
const alertListeners = new Set<(a: ApproverAlert) => void>();
let alertSeq = 0;

/** Raise one problem, once per key. Returns the alert, or null when that key was already raised. */
export function raiseApproverAlert(kind: AlertKind, key: string, line: string): ApproverAlert | null {
  const k = `${kind}:${key}`;
  if (raisedKeys.has(k)) return null;
  raisedKeys.add(k);
  if (raisedKeys.size > 2_000) { const keep = [...raisedKeys].slice(-1_000); raisedKeys.clear(); keep.forEach((x) => raisedKeys.add(x)); }
  const alert: ApproverAlert = { id: `apa_${Date.now().toString(36)}_${(alertSeq += 1)}`, kind, line: line.replace(/\s+/g, ' ').trim().slice(0, 400), at: new Date().toISOString() };
  alerts.push(alert);
  if (alerts.length > 200) alerts.splice(0, alerts.length - 200);
  logger.warn('kingmaker-approver', `alert ${kind}`, { alertId: alert.id });
  for (const l of alertListeners) { try { l(alert); } catch { /* never breaks the loop */ } }
  return alert;
}
/** Let a key be raised again (a stale feed that recovered, a token that works again). */
function clearAlertKey(kind: AlertKind, key: string): void { raisedKeys.delete(`${kind}:${key}`); }
export function recentApproverAlerts(limit = 50): ApproverAlert[] { return alerts.slice(-limit); }
export function onApproverAlert(listener: (a: ApproverAlert) => void): () => void { alertListeners.add(listener); return () => alertListeners.delete(listener); }

// ── Persistent on/off (owner-on at the console; the kill switch) ─────────────────────────────────────────────────────

export interface ApproverState { ownerEnabledAt: string | null; ownerEnabledBy: string | null; paused: boolean; pausedAt: string | null; pausedVia: string | null }
const OFF: ApproverState = { ownerEnabledAt: null, ownerEnabledBy: null, paused: false, pausedAt: null, pausedVia: null };

export function approverStatePath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.SOLOMON_APPROVER_STATE_PATH) return resolve(env.SOLOMON_APPROVER_STATE_PATH);
  return join(env.SOLOMON_DATA_DIR ? resolve(env.SOLOMON_DATA_DIR) : resolve(process.cwd(), 'data'), 'kingmaker-approver.json');
}
/** A missing, unreadable or malformed file is OFF. */
export function readApproverState(): ApproverState {
  try {
    const j = JSON.parse(readFileSync(approverStatePath(), 'utf8')) as Partial<ApproverState>;
    return {
      ownerEnabledAt: typeof j.ownerEnabledAt === 'string' ? j.ownerEnabledAt : null,
      ownerEnabledBy: typeof j.ownerEnabledBy === 'string' ? j.ownerEnabledBy : null,
      paused: j.paused !== false, // anything but an explicit false is paused
      pausedAt: typeof j.pausedAt === 'string' ? j.pausedAt : null,
      pausedVia: typeof j.pausedVia === 'string' ? j.pausedVia : null,
    };
  } catch { return { ...OFF }; }
}
function writeApproverState(state: ApproverState): void {
  const path = approverStatePath();
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(tmp, path);
}

let pausedNow = false; // the in-memory latch the pass checks between items (set before the file is written)
let haltedReason: string | null = null; // stopped on its own (auth, repeated failures) until the owner turns it on again

/** OWNER CONSOLE ONLY (the route checks). Turns approvals on, clears the kill switch and any halt. */
export function enableApprovals(actor: string): ApproverState {
  const state: ApproverState = { ownerEnabledAt: new Date().toISOString(), ownerEnabledBy: actor.slice(0, 80), paused: false, pausedAt: null, pausedVia: null };
  writeApproverState(state);
  pausedNow = false;
  haltedReason = null;
  clearAlertKey('loop_stopped', 'halt');
  clearAlertKey('auth_failure', 'approver');
  logger.audit('kingmaker-approver', 'Approvals turned on at the owner console', { actor: state.ownerEnabledBy });
  return state;
}

/** The kill switch. Anyone may stop it (stopping is always safe). Immediate: the running pass stops before its next approve. */
export function pauseApprovals(via: string): ApproverState {
  pausedNow = true;
  const prev = readApproverState();
  const state: ApproverState = { ...prev, paused: true, pausedAt: new Date().toISOString(), pausedVia: via.slice(0, 40) };
  try { writeApproverState(state); } catch (error) { logger.error('kingmaker-approver', 'Could not persist the pause (it holds in memory)', { message: error instanceof Error ? error.message : String(error) }); }
  logger.audit('kingmaker-approver', 'Approvals paused (kill switch)', { via: state.pausedVia });
  return state;
}

export type ApproverRunState = 'running' | 'no-token' | 'never-enabled' | 'paused' | 'halted';
export function approverRunState(): ApproverRunState {
  if (!isSeatConfigured('approver')) return 'no-token';
  const s = readApproverState();
  if (!s.ownerEnabledAt) return 'never-enabled';
  if (pausedNow || s.paused) return 'paused';
  if (haltedReason) return 'halted';
  return 'running';
}
const mayApproveNow = () => approverRunState() === 'running';

// ── Kill-switch words ────────────────────────────────────────────────────────────────────────────────────────────────

/** "stop approving", "pause approvals", "stop auto-approving", "turn off approvals", "kill the approvals". */
export const STOP_APPROVING = /^\s*(?:(?:hey|ok|okay)\s+\w+[,\s]+)?(?:please\s+)?(?:(?:stop|pause|halt|freeze|kill|disable|suspend|cut)\s+(?:the\s+|all\s+|your\s+)?(?:auto[-\s]?)?(?:approv(?:ing|als?)|approver)|turn\s+(?:off\s+(?:the\s+|all\s+)?(?:auto[-\s]?)?approv(?:ing|als?)|(?:the\s+|all\s+)?(?:auto[-\s]?)?approv(?:ing|als?)\s+off)|no\s+more\s+(?:auto[-\s]?)?approv(?:ing|als?))(?:\s+(?:now|right\s+now|immediately))?(?:\s+please)?[.!]*\s*$/i;
export function isStopApproving(text: string): boolean { return STOP_APPROVING.test(String(text ?? '')); }
export const STOPPED_LINE = 'Approvals are paused. I will not approve anything until you turn them back on at the console (:approvals on).';

// ── One pass ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface PassResult { ran: boolean; state: ApproverRunState; approved: string[]; skipped: Array<{ id: string; why: string }>; conflicts: string[]; failed: string[] }

const settled = new Set<string>(); // ids this run has decided or must never retry (approved, 409, failed)
let consecutiveFailures = 0;
let passing = false;

function halt(reason: string, line: string): void {
  haltedReason = reason;
  raiseApproverAlert('loop_stopped', 'halt', line);
}

/** The auth-failure alert, naming the key actually in use (its own approver token, or the master key). */
function refusedLine(when = ''): string {
  return seatSource('approver') === 'master'
    ? `The CRM refused the master key${when}. Approvals stopped; issue a new Kingmaker master key in Connections (:key ronin-crm), then :approvals on.`
    : `The CRM refused the Kingmaker approver token${when}. Approvals stopped; mint a new token in Connections (:key ronin-approver), then :approvals on.`;
}

/** Approvals go through /mcp/solomon only; never /mcp/kingmaker (read-only) or anything else. */
export function approverEndpointAllowed(serverUrl: string | null): boolean {
  if (!serverUrl) return false;
  try { return new URL(serverUrl).pathname.replace(/\/+$/, '') === '/mcp/solomon'; } catch { return false; }
}

export async function runApproverPass(config: ApproverConfig = approverConfig(), nowMs: number = Date.now()): Promise<PassResult> {
  const result: PassResult = { ran: false, state: approverRunState(), approved: [], skipped: [], conflicts: [], failed: [] };
  if (result.state !== 'running' || passing) return result;
  const caller = seatCaller('approver');
  if (!caller) return { ...result, state: 'no-token' };
  const names = config.tools ?? DEFAULT_APPROVER_TOOLS;
  // /mcp/kingmaker is READ-ONLY (ronininc-crm #177 on #173): an approve goes only through /mcp/solomon. A seat pointed
  // anywhere else approves nothing.
  if (!approverEndpointAllowed(seatServerUrl('approver'))) {
    raiseApproverAlert('contract', 'approver-endpoint', 'I approved nothing: the approver seat does not point at the CRM\'s /mcp/solomon (/mcp/kingmaker is read-only). Re-add the token with :key ronin-approver.');
    halt('contract', 'Approvals stopped: the approver seat is not on /mcp/solomon.');
    return result;
  }
  passing = true;
  result.ran = true;
  try {
    const tools = caller.listTools ? await caller.listTools() : null;
    if (!tools?.ok) {
      const auth = /MCP_HTTP_40[13]/.test(tools?.error ?? '');
      if (auth) {
        raiseApproverAlert('auth_failure', 'approver', refusedLine());
        halt('auth', 'Approvals stopped: the approver token was refused.');
      } else noteFailure('the CRM did not list its tools');
      return result;
    }
    // On the master key the CRM decides which tools it gets on /mcp/solomon. If it does not offer the approval tools,
    // say so once and stop, instead of failing every pass.
    if (!tools.tools.some((t) => t.name === names.list) || !tools.tools.some((t) => t.name === names.approve)) {
      const master = seatSource('approver') === 'master';
      raiseApproverAlert('contract', 'approver-tools', master
        ? 'I approved nothing: the CRM does not offer the approval tools to the master key yet. Add a Kingmaker approver token (:key ronin-approver), or ask the CRM to serve approvals to the master key, then :approvals on.'
        : `I approved nothing: the CRM does not offer ${names.list} and ${names.approve} to this token. Mint a Kingmaker approver token in Connections (:key ronin-approver), then :approvals on.`);
      halt('contract', 'Approvals stopped: the CRM does not offer the approval tools to this key.');
      return result;
    }
    const idField = approveIdField(tools.tools, names.approve);
    const listed = await caller.callTool(names.list, {});
    const cls = classifyCall(listed);
    if (cls === 'auth') {
      raiseApproverAlert('auth_failure', 'approver', refusedLine());
      halt('auth', 'Approvals stopped: the approver token was refused.');
      return result;
    }
    if (cls !== 'ok') { noteFailure(`${names.list} failed (${callText(listed)})`); return result; }
    consecutiveFailures = 0;
    const r = listed.result as { structuredContent?: unknown; content?: Array<{ type?: string; text?: string }> } | undefined;
    let data: unknown = r?.structuredContent;
    if (data === undefined) { const t = r?.content?.find((c) => c?.type === 'text')?.text; try { data = t ? JSON.parse(t) : null; } catch { data = null; } }
    const { items, belts } = normalizePending(data);
    const nowS = Math.floor(nowMs / 1000);
    for (const item of items) {
      if (!mayApproveNow()) break; // the kill switch, mid-pass
      if (settled.has(item.id)) continue;
      const d = decideItem(item, { nowS, ceilingCents: config.ceilingCents, expiryMarginS: config.expiryMarginS, belts });
      if (d.action === 'skip') {
        result.skipped.push({ id: item.id, why: d.why });
        if (d.alert) raiseApproverAlert(d.alert.kind, item.id, d.alert.line);
        continue;
      }
      if (result.approved.length >= config.maxPerTick) { result.skipped.push({ id: item.id, why: 'pass limit' }); continue; }
      if (!idField) {
        raiseApproverAlert('contract', 'approve_item-schema', `I approved nothing: the CRM's ${names.approve} is missing or takes neither id nor item_id, so I cannot address an item safely.`);
        break;
      }
      if (!mayApproveNow()) break;
      settled.add(item.id); // decided by this run: never sent twice, whatever comes back
      const sent = await caller.callTool(names.approve, approveArgs(item, d, idField));
      const outcome = classifyCall(sent);
      if (outcome === 'ok') { result.approved.push(item.id); logger.audit('kingmaker-approver', 'Approved', { itemId: item.id, kind: item.kind, beltId: item.beltId, amountCents: item.amountCents }); continue; }
      if (outcome === 'conflict') {
        result.conflicts.push(item.id);
        raiseApproverAlert('conflict_409', item.id, `The CRM answered 409 on ${item.kind === 'trade' ? 'trade' : 'belt item'} "${item.summary.slice(0, 80) || item.id}": nothing was submitted, and I will not retry it. ${callText(sent)}`);
        continue;
      }
      if (outcome === 'auth') {
        raiseApproverAlert('auth_failure', 'approver', refusedLine(' mid-pass'));
        halt('auth', 'Approvals stopped: the approver token was refused.');
        break;
      }
      result.failed.push(item.id);
      raiseApproverAlert('submit_failed', item.id, `Approving "${item.summary.slice(0, 80) || item.id}" failed, and I will not retry it: ${callText(sent)}`);
    }
    return result;
  } catch (error) {
    noteFailure(error instanceof Error ? error.message : String(error));
    return result;
  } finally {
    passing = false;
    result.state = approverRunState();
  }
}

function noteFailure(why: string): void {
  consecutiveFailures += 1;
  logger.warn('kingmaker-approver', 'pass failed', { consecutive: consecutiveFailures, why: why.replace(/ronin_[a-z]+_[0-9a-f]{8,}/gi, '[token]').slice(0, 160) });
  if (consecutiveFailures >= 3) halt('failures', `Approvals stopped after three failed passes in a row (${why.slice(0, 120)}). Check the CRM, then :approvals on.`);
}

// ── Seeker dock, the capital heartbeat, Kronos freshness ─────────────────────────────────────────────────────────────

let docked = false;
let kronosStale = false;

/** Docking is OFF unless SOLOMON_SEEKER_DOCK=1: once docked, every office (Mia) question waits on Kingmaker, so it docks
 *  only together with the answer loop below (ronininc-crm #176). */
export const seekerDockEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => env.SOLOMON_SEEKER_DOCK === '1';

// The assistant Kingmaker docks as: each CRM names its own (Seeker on the Ronin CRM, Mia on Orosolu) in its dock reply.
// Until a CRM has said, the Ronin CRM's is Seeker and any other CRM's is "the CRM's assistant". Alerts use this name.
let seatAssistant: { origin: string; name: string } | null = null;
function assistantAt(origin: string | null): string {
  if (origin && seatAssistant?.origin === origin) return seatAssistant.name;
  return origin === RONIN_SEAT_ORIGIN ? 'Seeker' : 'the CRM\'s assistant';
}
const seatAssistantName = (env: NodeJS.ProcessEnv = process.env): string => assistantAt(sealedSeatOrigin('seeker', env));

export async function dockSeeker(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (!seekerDockEnabled(env) || !isSeatConfigured('seeker')) return false;
  // The token docks only on the CRM that issued it, and only while that is still this device's home CRM.
  const sealed = sealedSeatOrigin('seeker', env);
  const home = seatOrigin(env);
  if (sealed !== home) {
    const host = (origin: string | null) => (origin ? new URL(origin).host : 'this device\'s CRM');
    const who = assistantAt(sealed);
    raiseApproverAlert('auth_failure', 'seeker-origin', `The dock token for ${who} was issued by ${host(sealed)}; connect it again for ${host(home)} (:key ronin-seeker). Kingmaker is not docked as ${who}.`);
    return false;
  }
  const r = await seatHttp('seeker', seekerDockUrl(env), { method: 'POST', body: { label: 'Kingmaker' } });
  if (r.ok) {
    const name = String((r.json as { name?: unknown } | null)?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (name && sealed) seatAssistant = { origin: sealed, name };
    docked = true; clearAlertKey('auth_failure', 'seeker'); clearAlertKey('auth_failure', 'seeker-origin'); return true;
  }
  const who = assistantAt(sealed);
  if (r.status === 401 || r.status === 403) raiseApproverAlert('auth_failure', 'seeker', `The CRM refused the dock token for ${who} (${r.status}), so Kingmaker is not docked as ${who}. Mint a new one in Connections (:key ronin-seeker), or issue a new master key (:key ronin-crm) if that is what it uses.`);
  else logger.warn('kingmaker-approver', 'Seeker dock failed', { status: r.status, error: r.error ?? null });
  return false;
}
export async function undockSeeker(): Promise<boolean> {
  if (!docked && !isSeatConfigured('seeker')) return false;
  stopSeekerTimers();
  const r = await seatHttp('seeker', seekerUndockUrl(seekerEnv), { method: 'POST', body: {}, timeoutMs: 5_000 });
  docked = false;
  return r.ok;
}

// ── The Seeker answer loop (only while docked) ──────────────────────────────────────────────────────────────────────
// ronininc-crm #176: while docked, office questions queue for Seeker (mia_inbox {} → { asks[{id, asker_name, question,
// context, created_at}], dock }) and are answered with mia_answer { ask_id, answer }. There is no separate check-in
// route (#176 at 506a223): every mia_inbox / mia_answer on /mcp/seeker updates the dock's last_seen, a dock counts as
// live only if seen in the last 120 s, and stale docks are cleaned up by the CRM; if Seeker has not answered in 20 s the
// phone speaks the cloud answer. So: the 5 s mia_inbox poll IS the heartbeat (on SOLOMON_SEEKER_CHECKIN_URL, default
// /mcp/seeker); if no poll has succeeded for over 120 s the client treats itself as undocked and re-docks; answer only
// what can be answered from read-only CRM data well inside 20 s, and leave anything else alone (the cloud takes it). Never a write: the only tools called are mia_inbox, team_status,
// situation_report and mia_answer (which posts text and changes no CRM record). Undock on stop and on any fatal error.

export const SEEKER_POLL_MS = 5_000;
/** The CRM's dock liveness window: a dock not seen for this long is stale. */
export const SEEKER_STALE_MS = 120_000;
const SEEKER_WATCHDOG_MS = 15_000;
export const SEEKER_ANSWER_BUDGET_S = 15;
export interface MiaAsk { id: string; askerName: string; question: string; context: string | null; createdAt: number | null }
/** A read-only answerer: an answer, or null to leave the question to the CRM's cloud answer. */
export type SeekerAnswerer = (ask: MiaAsk, read: (tool: 'team_status' | 'situation_report') => Promise<unknown>) => Promise<string | null>;

const TEAM_Q = /\b(?:team|everyone|everybody|who(?:'s| is)\s+(?:on|working|around|in)|where(?:'s| is| are)\s+(?:every(?:one|body)|the team|people)|status|crm status)\b/i;
const NUMBERS_Q = /\b(?:pipeline|leads?|contacts?|meetings?|campaigns?|revenue|replies|situation|numbers|how (?:are|is) (?:we|things|business))\b/i;
/** The default: team questions from team_status.spoken, pipeline questions from situation_report's counts; else null. */
export const readOnlyAnswerer: SeekerAnswerer = async (ask, read) => {
  const q = ask.question;
  if (TEAM_Q.test(q)) {
    const t = await read('team_status') as { spoken?: unknown } | null;
    return typeof t?.spoken === 'string' && t.spoken.trim() ? t.spoken.trim().slice(0, 1500) : null;
  }
  if (NUMBERS_Q.test(q)) {
    const r = await read('situation_report') as Record<string, unknown> | null;
    if (!r || typeof r !== 'object') return null;
    const parts: string[] = [];
    const walk = (o: Record<string, unknown>, prefix = '') => { for (const [k, v] of Object.entries(o)) { if (parts.length >= 12) return; if (typeof v === 'number' && Number.isFinite(v)) parts.push(`${prefix}${k.replace(/_/g, ' ')}: ${v}`); else if (v && typeof v === 'object' && !Array.isArray(v) && !prefix) walk(v as Record<string, unknown>, `${k.replace(/_/g, ' ')} `); } };
    walk(r);
    return parts.length ? `From the CRM right now: ${parts.join('; ')}.`.slice(0, 1500) : null;
  }
  return null;
};

let answerer: SeekerAnswerer = readOnlyAnswerer;
export function __setSeekerAnswererForTests(fn: SeekerAnswerer | null): void { answerer = fn ?? readOnlyAnswerer; }
const answeredAsks = new Set<string>();
let seekerPolling = false;
let seekerPollStartedMs = 0;
let seekerLastSeenMs = 0;
let seekerEnv: NodeJS.ProcessEnv = process.env;
export function __setSeekerLastSeenForTests(ms: number): void { seekerLastSeenMs = ms; }

/** The heartbeat endpoint: SOLOMON_SEEKER_CHECKIN_URL when it is an https URL on the origin the Seeker token was sealed
 *  for, else /mcp/seeker there. */
export function seekerCheckinUrl(env: NodeJS.ProcessEnv = process.env): string {
  const origin = sealedSeatOrigin('seeker', env);
  const dflt = origin ? `${origin}/mcp/seeker` : RONIN_SEATS.seeker.serverUrl;
  const v = String(env.SOLOMON_SEEKER_CHECKIN_URL ?? '').trim();
  try { const u = new URL(v); return u.protocol === 'https:' && u.origin === new URL(dflt).origin ? u.toString() : dflt; } catch { return dflt; }
}

async function seekerFatal(why: string): Promise<void> {
  raiseApproverAlert('loop_stopped', 'seeker', `Kingmaker undocked as ${seatAssistantName(seekerEnv)}: ${why}. Office questions go back to the CRM's own brain.`);
  stopSeekerTimers();
  await undockSeeker().catch(() => false);
}

/** One poll: answer what is answerable in time; leave the rest to the cloud. */
export async function runSeekerAnswerPass(nowMs: number = Date.now()): Promise<{ answered: string[]; left: string[] }> {
  const out = { answered: [] as string[], left: [] as string[] };
  if (!docked || seekerPolling) return out;
  const caller = seatCaller('seeker');
  const heartbeat = seatCallerAt('seeker', seekerCheckinUrl(seekerEnv), seekerEnv);
  if (!caller || !heartbeat) { await seekerFatal('its dock token is gone'); return out; }
  seekerPolling = true; seekerPollStartedMs = nowMs;
  try {
    // The heartbeat: this call is what keeps the dock live on the CRM (last_seen).
    const inbox = await heartbeat.callTool('mia_inbox', {});
    const cls = classifyCall(inbox);
    if (cls === 'auth') { await seekerFatal('the CRM refused its dock token'); return out; }
    if (cls !== 'ok') return out; // transient: the next poll retries; the 120 s watchdog re-docks if it lasts
    const data = (dataOf(inbox) ?? {}) as { asks?: unknown; dock?: { docked?: unknown } };
    if (data.dock && data.dock.docked === false) { docked = false; logger.warn('kingmaker-approver', 'the CRM no longer counts Seeker as docked; re-docking', {}); void redockSeeker(); return out; }
    seekerLastSeenMs = nowMs;
    const asks: MiaAsk[] = (Array.isArray(data.asks) ? data.asks : []).flatMap((a) => {
      const x = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
      const id = typeof x.id === 'string' ? x.id : null; const question = typeof x.question === 'string' ? x.question : null;
      return id && question ? [{ id, question, askerName: String(x.asker_name ?? ''), context: typeof x.context === 'string' ? x.context : null, createdAt: typeof x.created_at === 'number' ? x.created_at : null }] : [];
    });
    const reads = new Map<string, Promise<unknown>>();
    const read = (tool: 'team_status' | 'situation_report') => {
      if (!reads.has(tool)) reads.set(tool, caller.callTool(tool, {}).then((c) => (classifyCall(c) === 'ok' ? dataOf(c) : null)));
      return reads.get(tool)!;
    };
    for (const ask of asks) {
      if (answeredAsks.has(ask.id)) continue;
      const age = ask.createdAt === null ? 0 : Math.floor(nowMs / 1000) - ask.createdAt;
      if (age > SEEKER_ANSWER_BUDGET_S) { out.left.push(ask.id); answeredAsks.add(ask.id); continue; } // too late: the cloud has it
      const timer = new Promise<null>((r) => setTimeout(() => r(null), Math.max(1, SEEKER_ANSWER_BUDGET_S - age) * 1000).unref?.());
      const answer = await Promise.race([answerer(ask, read).catch(() => null), timer]);
      answeredAsks.add(ask.id);
      if (!answer) { out.left.push(ask.id); continue; }
      const sent = await caller.callTool('mia_answer', { ask_id: ask.id, answer: answer.slice(0, 1500) });
      const c = classifyCall(sent);
      if (c === 'ok') { out.answered.push(ask.id); seekerLastSeenMs = Math.max(seekerLastSeenMs, nowMs); }
      else if (c === 'auth') { await seekerFatal('the CRM refused its dock token'); break; }
      else out.left.push(ask.id);
    }
    if (answeredAsks.size > 2_000) answeredAsks.clear();
  } finally { seekerPolling = false; }
  return out;
}

let seekerPollTimer: ReturnType<typeof setInterval> | null = null;
let seekerWatchdogTimer: ReturnType<typeof setInterval> | null = null;
function stopSeekerTimers(): void {
  if (seekerPollTimer) clearInterval(seekerPollTimer);
  if (seekerWatchdogTimer) clearInterval(seekerWatchdogTimer);
  seekerPollTimer = seekerWatchdogTimer = null;
}
let redocking = false;
/** Treat the dock as gone and dock again (the CRM cleans up a stale dock on its own). A refused token is fatal there. */
async function redockSeeker(nowMs: number = Date.now()): Promise<boolean> {
  if (redocking) return false;
  redocking = true;
  try {
    docked = false; seekerPolling = false;
    const ok = await dockSeeker(seekerEnv);
    if (ok) seekerLastSeenMs = nowMs;
    else if (!isSeatConfigured('seeker')) stopSeekerTimers();
    return ok;
  } finally { redocking = false; }
}
/** If no poll has reached the CRM for over 120 s (stalled, hung or failing), the CRM no longer routes questions here:
 *  treat it as undocked and re-dock. Runs on its own timer, so a hung poll cannot hold it up. */
export async function seekerWatchdog(nowMs: number = Date.now()): Promise<'ok' | 'redocked' | 'redock-failed' | 'idle'> {
  if (!seekerPollTimer && !docked) return 'idle';
  const stalled = nowMs - seekerLastSeenMs > SEEKER_STALE_MS || (seekerPolling && nowMs - seekerPollStartedMs > SEEKER_STALE_MS);
  if (docked && !stalled) return 'ok';
  logger.warn('kingmaker-approver', 'Seeker heartbeat stale; re-docking', { lastSeenAgoMs: nowMs - seekerLastSeenMs });
  return (await redockSeeker(nowMs)) ? 'redocked' : 'redock-failed';
}
/** Dock (flag on), then poll mia_inbox every 5 s (the heartbeat) with a 120 s staleness watchdog. No re-dock check-in. */
export async function startSeekerDock(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  seekerEnv = env;
  if (!(await dockSeeker(env))) return false;
  stopSeekerTimers(); seekerLastSeenMs = Date.now(); seekerPolling = false;
  seekerPollTimer = setInterval(() => { void runSeekerAnswerPass().catch(() => null); }, SEEKER_POLL_MS);
  seekerWatchdogTimer = setInterval(() => { void seekerWatchdog().catch(() => null); }, SEEKER_WATCHDOG_MS);
  seekerPollTimer.unref?.(); seekerWatchdogTimer.unref?.();
  void runSeekerAnswerPass().catch(() => null);
  return true;
}

/** Kronos freshness from a capital or team_status payload: true fresh, false stale, null unknown. */
export function kronosFresh(payload: unknown): boolean | null {
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const k = (p.kronos && typeof p.kronos === 'object' ? p.kronos : p) as Record<string, unknown>;
  if (typeof k.fresh === 'boolean') return k.fresh;
  if (typeof k.age_s === 'number' && typeof k.stale_after_s === 'number') return k.age_s <= k.stale_after_s;
  return null;
}
const dataOf = (call: McpToolCallResult): unknown => {
  const r = call.result as { structuredContent?: unknown; content?: Array<{ type?: string; text?: string }> } | undefined;
  if (r?.structuredContent !== undefined) return r.structuredContent;
  const t = r?.content?.find((c) => c?.type === 'text')?.text;
  try { return t ? JSON.parse(t) : null; } catch { return null; }
};

export async function capitalBeat(): Promise<{ beat: boolean; kronos: boolean | null }> {
  let beat = false;
  if (isSeatConfigured('local')) {
    const r = await seatHttp('local', capitalHeartbeatUrl(), { method: 'POST', body: {} });
    beat = r.ok;
    if (r.ok) clearAlertKey('auth_failure', 'local');
    else if (r.status === 401 || r.status === 403) raiseApproverAlert('auth_failure', 'local', `The CRM refused the Kingmaker local token (${r.status}); the capital heartbeat stopped. Mint a new one in Connections (:key ronin-local), or issue a new master key (:key ronin-crm) if that is what it uses.`);
  }
  // Kronos: the capital seat's own read, else Seeker's team_status.
  let fresh: boolean | null = null;
  const local = seatCaller('local');
  if (local) { const c = await local.callTool('get_kronos_forecasts', {}); if (classifyCall(c) === 'ok') fresh = kronosFresh(dataOf(c)); }
  if (fresh === null) { const seeker = seatCaller('seeker'); if (seeker) { const c = await seeker.callTool('team_status', {}); if (classifyCall(c) === 'ok') fresh = kronosFresh(dataOf(c)); } }
  if (fresh === false && !kronosStale) { kronosStale = true; raiseApproverAlert('kronos_stale', 'kronos', 'Kronos forecasts are stale: nothing new in over a day.'); }
  if (fresh === true && kronosStale) { kronosStale = false; clearAlertKey('kronos_stale', 'kronos'); }
  return { beat, kronos: fresh };
}

// ── Lifecycle ────────────────────────────────────────────────────────────────────────────────────────────────────────

let passTimer: ReturnType<typeof setInterval> | null = null;
let beatTimer: ReturnType<typeof setInterval> | null = null;
let unsubscribeSeats: (() => void) | null = null;
let started = false;

/** Kingmaker's seats + the approval loop. Only when SOLOMON_KINGMAKER_SEATS=1 (Kingmaker sets it); else inert. */
export function startKingmakerSeats(env: NodeJS.ProcessEnv = process.env): boolean {
  if (started || env.SOLOMON_KINGMAKER_SEATS !== '1') return false;
  started = true;
  const config = approverConfig(env);
  pausedNow = false; // the persisted state file is the authority on start
  void startSeekerDock(env).catch(() => false);
  void capitalBeat().catch(() => null);
  passTimer = setInterval(() => { void runApproverPass(config).catch(() => null); }, config.intervalMs);
  beatTimer = setInterval(() => { void capitalBeat().catch(() => null); }, config.heartbeatMs);
  passTimer.unref?.(); beatTimer.unref?.();
  setTimeout(() => { void runApproverPass(config).catch(() => null); }, 15_000).unref?.();
  unsubscribeSeats = onSeatChanged((seat) => { if (seat === 'seeker') void startSeekerDock(env).catch(() => false); if (seat === 'local') void capitalBeat().catch(() => null); });
  logger.info('kingmaker-approver', 'Kingmaker seats started', { intervalMs: config.intervalMs, ceilingCents: config.ceilingCents, state: approverRunState() });
  return true;
}

/** Kingmaker stopping: undock Seeker and stop both timers. Not an alert (the owner stopped it). */
export async function stopKingmakerSeats(): Promise<void> {
  if (passTimer) clearInterval(passTimer);
  if (beatTimer) clearInterval(beatTimer);
  passTimer = beatTimer = null;
  unsubscribeSeats?.(); unsubscribeSeats = null;
  started = false;
  await undockSeeker().catch(() => false);
}

export function approverStatus() {
  const s = readApproverState();
  const c = approverConfig();
  return {
    state: approverRunState(), ownerEnabledAt: s.ownerEnabledAt, pausedAt: s.pausedAt, pausedVia: s.pausedVia, halted: haltedReason,
    seats: { approver: isSeatConfigured('approver'), seeker: isSeatConfigured('seeker'), local: isSeatConfigured('local') },
    docked, dockEnabled: seekerDockEnabled(), kronosStale, intervalMs: c.intervalMs, localCeilingCents: c.ceilingCents, maxPerTick: c.maxPerTick,
  };
}

export function __resetKingmakerApproverForTests(): void {
  alerts.length = 0; raisedKeys.clear(); settled.clear(); consecutiveFailures = 0; passing = false;
  pausedNow = false; haltedReason = null; docked = false; kronosStale = false; seatAssistant = null;
  stopSeekerTimers(); answeredAsks.clear(); seekerPolling = false; seekerLastSeenMs = 0; seekerEnv = process.env; redocking = false; answerer = readOnlyAnswerer;
  if (existsSync(approverStatePath())) writeFileSync(approverStatePath(), JSON.stringify(OFF));
}
