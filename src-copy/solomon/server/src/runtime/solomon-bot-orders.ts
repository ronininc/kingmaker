// SOLOMON'S BOT ORDERS — the floor's bots carry data TO Solomon, and Solomon gives them marching orders.
//
// Operator, 2026-10-06: "my bots should be carrying data to Solomon and then Solomon is supposed to make that data
// profitable by giving the bots marching orders." The floor loop (solomon-floor-loop.ts) works each CRM's task queue;
// it never read what the CRM's bots (its Station belts) were doing. This lane does, on the same tick, for the same CRMs
// (the owner's connected CRM and every operator-owned CRM a binding attached; a client's CRM stays default-deny):
//   1. READ   the CRM's bot report — the tool that declares the role floor.bot_report (never a name).
//   2. PLAN   a pure, deterministic planner (planBotOrders; no model) ranks the belts by money potential and decides:
//             • an ON belt with supply and no open batch, idle longer than SOLOMON_BOT_ORDERS_IDLE_HOURS (6 h), whose
//               report offers run_batch → run it now (the CRM gates it 'auto'); at most once per belt per window,
//               whatever the tick count, refused or not;
//             • batches waiting at the owner's review gate → ONE consolidated word-ask per pass;
//             • work whose next step sends, publishes, lists or posts (the report's pass 'station_tap') → a Station-tap ask:
//               no CRM tool releases it; on the owner's word Solomon's own browser opens that review and proposes pressing
//               the Station's own Approve by its exact name (station-tap.ts), and his yes presses it;
//             • a paused belt with inventory → a word-ask to start it, the biggest stock first;
//             • an ON belt that is starved → what it needs, as information. No order.
//             Nothing here orders a price, money or a send; approve_gate (a release) runs only after the owner's word.
//   3. ASK    word-asks show in the control dock beside the proposals (event 'bot_orders.asks') with at most one
//             spoken line per pass, and only when an ask is new. The owner answers in his own words ("approve them",
//             "approve newsletter", "start wholesale"): interceptBotOrderWord turns that into a broker PROPOSAL with a
//             read-back (origin 'bot-orders'), and his "yes, go ahead" (owner_voice or operator_typed — never an
//             unverified voice, a local program or no principal) runs the CRM's confirm-gated order tool with
//             approval = { principal, words, approved_at (unix seconds), receipt_id }. The broker's approval is spent
//             once; each order it carries gets its own receipt ("<approval id>:<item or belt>"), because the CRM spends a
//             receipt once — and every receipt is on the hash-chained ledger, with its parent approval, before it runs.
//             A refusal the CRM states (an MCP isError carrying {ok:false, note}) is logged 'refused' with its note.
//   4. LOG    every order and outcome goes to the hash-chained ledger (appendLedger) and to the CRM's own order log
//             (a floor.settle tool shaped {order, belt_id, item_id?, outcome, note, receipt_id?}).
// Off with SOLOMON_BOT_ORDERS=off; SOLOMON_FLOOR_LOOP=off stops it too.

import { createHash } from 'node:crypto';
import { floorCrms, type FloorCrm } from './solomon-floor-loop.js';
import { crmGateFor, missingRequired, type CrmTool } from './crm-tool-bridge.js';
import { roninCrmOwnerTenant } from './ronin-crm-mcp.js';
import { appendLedger } from '../storage/ledger.js';
import {
  CS_KEYS, canAuthorize, getControlService,
  type ActionBroker, type ActionProposal, type ContinuationResult, type EffectVerdict, type Principal, type RiskTier, type ToolDescriptor,
} from './control-surface/contracts.js';
import type { ControlSourceEventBus } from './control-surface/authority/event-bus.js';
import type { ControlTurnResultWithMeta } from './control-surface/integration/control-turn-data.js';
import { appendTurnDecisionLedger } from './control-surface/integration/turn-audit.js';
import { ownerRequiredLine } from './control-surface/integration/unverified-policy.js';
import { logger } from '../utils/logging.js';
import { parseStationTap, showAndProposeStationPress, stationReviewUrl, type StationTap } from './station-tap.js';

// ── The protocol: found by the roles a CRM declares (tools/list `_meta['solomon/role']`) ─────────────────────────────
export const BOT_ORDER_ROLES = { report: 'floor.bot_report', order: 'floor.order', settle: 'floor.settle', orderLog: 'floor.order_log' } as const;
export type BotOrderKind = 'run_batch' | 'start' | 'stop' | 'approve_gate';
const ORDER_KINDS: readonly BotOrderKind[] = ['run_batch', 'start', 'stop', 'approve_gate'];
export type OrderLogOutcome = 'done' | 'refused' | 'asked' | 'failed';

/** One CRM's bot-order tools: the report to read, the tools allowed to carry an order, and its order log (if any). */
export interface BotOrderProtocol { report: string; orders: ReadonlySet<string>; orderLog: string | null }

const props = (t: CrmTool): Record<string, unknown> => (t.schema?.properties ?? {}) as Record<string, unknown>;
/** The order log is a floor.settle tool, told apart from the floor's other settle tools by its own shape. */
function isOrderLog(t: CrmTool): boolean {
  if (t.role === BOT_ORDER_ROLES.orderLog) return true;
  if (t.role !== BOT_ORDER_ROLES.settle) return false;
  const p = props(t);
  return ('order' in p && 'outcome' in p && 'belt_id' in p) || /order_?log/i.test(t.name);
}

/** The CRM's bot-order protocol by declared role, or null when it offers no bot report. */
export function resolveBotOrderProtocol(tools: CrmTool[]): BotOrderProtocol | null {
  const report = tools.find((t) => t.role === BOT_ORDER_ROLES.report);
  if (!report) return null;
  const orders = new Set(tools.filter((t) => t.role === BOT_ORDER_ROLES.order).map((t) => t.name));
  // Shape first (an explicit role, or a settle tool taking order + outcome + belt_id); the name only breaks a tie.
  const logs = tools.filter(isOrderLog).sort((a, b) => Number(/order_?log/i.test(b.name)) - Number(/order_?log/i.test(a.name)));
  return { report: report.name, orders, orderLog: logs[0]?.name ?? null };
}

// ── The report (CRM data: normalised, clipped, never trusted to name anything outside its declared tools) ────────────
export type OfferGate = 'auto' | 'word' | 'station_tap';
export interface BeltOrderOffer { order: BotOrderKind; tool: string; gate: OfferGate }
/** How a waiting item passes (the CRM says): 'word' — its order tool with the owner's word; 'station_tap' — only the
 *  Station's own Approve, pressed with the bytes on screen; 'receipt' — approved where it lives. Absent → 'word'. */
export type GatePass = 'word' | 'station_tap' | 'receipt';
export interface WaitingItem { item_id: string; title: string; stage: string; since: number | null; pass?: GatePass; station_tap?: StationTap }
export interface BotBelt {
  id: string; label: string; on: boolean; started_by: string | null; last_run_at: number | null;
  runs_24h: { done: number; failed: number; blocked: number }; items_by_state: Record<string, number>;
  waiting_on_owner: WaitingItem[]; starved: { reason: string } | null; inventory: { label: string; count: number } | null;
  money: { revenue_cents: number; cost_cents: number }; orders: BeltOrderOffer[];
}
export interface BotReport { generated_at: number | null; belts: BotBelt[] }

const text = (v: unknown, n: number): string => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && /^-?\d+(?:\.\d+)?$/.test(v.trim()) ? Number(v) : 0);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
/** A time as epoch ms: unix seconds, epoch ms, or an ISO string; null when it can't be read. */
export function toEpochMs(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e12 ? v * 1000 : v;
  if (typeof v === 'string' && v.trim()) {
    if (/^\d+(?:\.\d+)?$/.test(v.trim())) return toEpochMs(Number(v));
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

export function parseBotReport(raw: unknown): BotReport | null {
  const r = obj(raw);
  if (!Array.isArray(r.belts)) return null;
  const belts: BotBelt[] = [];
  for (const b of r.belts as unknown[]) {
    const x = obj(b);
    const id = text(x.id, 80);
    if (!id) continue;
    const runs = obj(x.runs_24h);
    const inv = x.inventory && typeof x.inventory === 'object' ? obj(x.inventory) : null;
    const starved = x.starved && typeof x.starved === 'object' ? text(obj(x.starved).reason, 200) || 'no supply' : null;
    belts.push({
      id, label: text(x.label, 60) || id, on: x.on === true, started_by: x.started_by ? text(x.started_by, 60) : null,
      last_run_at: toEpochMs(x.last_run_at),
      runs_24h: { done: num(runs.done), failed: num(runs.failed), blocked: num(runs.blocked) },
      items_by_state: Object.fromEntries(Object.entries(obj(x.items_by_state)).map(([k, v]) => [text(k, 40), num(v)])),
      waiting_on_owner: (Array.isArray(x.waiting_on_owner) ? x.waiting_on_owner as unknown[] : []).map((w) => obj(w))
        .map((w): WaitingItem => {
          const pass = w.pass === 'word' || w.pass === 'station_tap' || w.pass === 'receipt' ? w.pass : undefined;
          const tap = pass === 'station_tap' ? parseStationTap(w.station_tap) : null;
          return { item_id: text(w.item_id, 80), title: text(w.title, 120), stage: text(w.stage, 40), since: toEpochMs(w.since), ...(pass ? { pass } : {}), ...(tap ? { station_tap: tap } : {}) };
        })
        .filter((w) => w.item_id),
      starved: starved ? { reason: starved } : null,
      inventory: inv ? { label: text(inv.label, 40) || 'items', count: Math.max(0, Math.floor(num(inv.count))) } : null,
      money: { revenue_cents: num(obj(x.money).revenue_cents), cost_cents: num(obj(x.money).cost_cents) },
      orders: (Array.isArray(x.orders) ? x.orders as unknown[] : []).map((o) => obj(o))
        .filter((o) => (ORDER_KINDS as readonly unknown[]).includes(o.order) && typeof o.tool === 'string' && o.tool && (o.gate === 'auto' || o.gate === 'word' || (o.gate === 'station_tap' && o.order === 'approve_gate')))
        .map((o) => ({ order: o.order as BotOrderKind, tool: text(o.tool, 120), gate: o.gate as OfferGate })),
    });
  }
  return { generated_at: toEpochMs(r.generated_at), belts };
}

// ── The planner (pure) ────────────────────────────────────────────────────────────────────────────────────────────────
export interface PlanOptions {
  nowMs: number;
  /** A belt idle at least this long gets a run_batch. */
  idleMs: number;
  /** When Solomon last ordered a run_batch for this belt (its own memory; the window holds even if the CRM lags). */
  lastOrderedAt?: (beltId: string) => number | undefined;
}
export interface PlannedRunBatch { order: 'run_batch'; belt_id: string; label: string; tool: string; idleMs: number | null }
export interface AskTarget { belt_id: string; label: string; tool: string; item_id?: string; title?: string; station_tap?: StationTap }
export type AskKind = 'approve_gate' | 'start' | 'station_tap';
export interface PlannedAsk { kind: AskKind; key: string; line: string; targets: AskTarget[]; inventory?: { label: string; count: number } }
export interface BeltRank { belt_id: string; label: string; net_cents: number; revenue_cents: number; stock: number; waiting: number; done_24h: number }
export interface BotOrderPlan { ranking: BeltRank[]; runs: PlannedRunBatch[]; asks: PlannedAsk[]; info: string[] }

const offer = (b: BotBelt, order: BotOrderKind, gate: OfferGate) => b.orders.find((o) => o.order === order && o.gate === gate) ?? null;
/** Item states that mean the belt still has an open batch (the CRM's station_run_batch refuses it), so it is not due. */
export const OPEN_BATCH_STATES: ReadonlySet<string> = new Set(['proposed', 'moving', 'at_gate', 'approved', 'queued_send', 'running', 'queued', 'in_progress']);
const spokenName = (label: string) => label.toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
const fmtCount = (n: number) => n.toLocaleString('en-US');
const list = (names: string[]) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')}, ${names[names.length - 1]}`);

/**
 * Money potential, best first: money the belt already makes (revenue − cost), then its revenue, then the supply it holds
 * (inventory in play), then finished work waiting on the owner, then its last-24h output. Ties by label: deterministic.
 */
export function rankBelts(belts: BotBelt[]): BeltRank[] {
  return belts.map((b) => ({
    belt_id: b.id, label: b.label, net_cents: b.money.revenue_cents - b.money.cost_cents, revenue_cents: b.money.revenue_cents,
    stock: b.inventory?.count ?? 0, waiting: b.waiting_on_owner.length, done_24h: b.runs_24h.done,
  })).sort((a, b) => b.net_cents - a.net_cents || b.revenue_cents - a.revenue_cents || b.stock - a.stock || b.waiting - a.waiting
    || b.done_24h - a.done_24h || a.label.localeCompare(b.label) || a.belt_id.localeCompare(b.belt_id));
}

/** The orders and asks one report earns. Pure: the same report, options and memory give the same plan. */
export function planBotOrders(report: BotReport, opts: PlanOptions): BotOrderPlan {
  const ranking = rankBelts(report.belts);
  const byId = new Map(report.belts.map((b) => [b.id, b]));
  const ranked = ranking.map((r) => byId.get(r.belt_id)!);
  const runs: PlannedRunBatch[] = [];
  const info: string[] = [];
  for (const b of ranked) {
    if (!b.on) continue;
    if (b.starved) { info.push(`${b.label} is starved: ${b.starved.reason}.`); continue; }
    const run = offer(b, 'run_batch', 'auto');
    if (!run) continue;
    // An open batch (anything still moving or at the owner's gate) means the next one is not due yet.
    if (b.waiting_on_owner.length || Object.entries(b.items_by_state).some(([state, n]) => OPEN_BATCH_STATES.has(state.toLowerCase()) && n > 0)) continue;
    const last = Math.max(b.last_run_at ?? 0, opts.lastOrderedAt?.(b.id) ?? 0);
    if (last && opts.nowMs - last < opts.idleMs) continue;
    runs.push({ order: 'run_batch', belt_id: b.id, label: b.label, tool: run.tool, idleMs: last ? opts.nowMs - last : null });
  }

  const asks: PlannedAsk[] = [];
  // Finished work first — it is the shortest way to money: it only needs the owner's word.
  const waiting: AskTarget[] = [];
  const taps: PlannedAsk[] = [];
  for (const b of ranked) {
    if (!b.waiting_on_owner.length) continue;
    const byWord = b.waiting_on_owner.filter((w) => !w.pass || w.pass === 'word');
    const byTap = b.waiting_on_owner.filter((w) => w.pass === 'station_tap');
    const elsewhere = b.waiting_on_owner.length - byWord.length - byTap.length;
    if (byWord.length) {
      const approve = offer(b, 'approve_gate', 'word');
      if (!approve) info.push(`${b.label} has ${byWord.length} waiting for you in the CRM.`);
      else for (const w of byWord) waiting.push({ belt_id: b.id, label: b.label, tool: approve.tool, item_id: w.item_id, title: w.title });
    }
    if (byTap.length) {
      // A send or a publish: no tool releases it. One ask per belt; the owner's word opens the oldest on his screen.
      const tap = offer(b, 'approve_gate', 'station_tap');
      const ready = tap ? byTap.filter((w) => w.station_tap) : [];
      if (ready.length) {
        const first = ready[0]!;
        taps.push({
          kind: 'station_tap', key: `station_tap:${b.id}:${ready.map((w) => `${w.item_id}@${w.station_tap!.name.slice(-12)}`).join(',')}`,
          line: `${b.label} has ${ready.length === 1 ? `"${first.title}"` : `${ready.length} waiting`} for your own Approve in the Station. Say 'approve ${spokenName(b.label)}' and I'll open ${ready.length === 1 ? 'it' : 'the first'} on your screen.`,
          targets: ready.map((w) => ({ belt_id: b.id, label: b.label, tool: tap!.tool, item_id: w.item_id, title: w.title, station_tap: w.station_tap })),
        });
      }
      if (ready.length < byTap.length) info.push(`${b.label} has ${byTap.length - ready.length} waiting for your own Approve in the Station.`);
    }
    if (elsewhere > 0) info.push(`${b.label} has ${elsewhere} waiting for your approval in the CRM.`);
  }
  if (waiting.length) {
    const labels = [...new Set(waiting.map((w) => w.label))];
    const line = waiting.length === 1
      ? `${labels[0]} has a batch waiting for your word. Say 'approve ${spokenName(labels[0]!)}'.`
      : `${waiting.length} batches are waiting for your word: ${list(labels)}. Say 'approve them', or name one.`;
    asks.push({ kind: 'approve_gate', key: `approve_gate:${waiting.map((w) => w.item_id).sort().join(',')}`, line, targets: waiting });
  }
  asks.push(...taps);
  // Then the paused belts sitting on stock, the biggest stock first.
  const paused = ranked.filter((b) => !b.on && (b.inventory?.count ?? 0) > 0 && offer(b, 'start', 'word'))
    .sort((a, b) => (b.inventory!.count - a.inventory!.count) || ranking.findIndex((r) => r.belt_id === a.id) - ranking.findIndex((r) => r.belt_id === b.id));
  for (const b of paused) {
    const inv = b.inventory!;
    asks.push({
      kind: 'start', key: `start:${b.id}`, inventory: inv,
      line: `${b.label} is off with ${fmtCount(inv.count)} ${inv.label}. Say 'start ${spokenName(b.label)}' and I'll start it.`,
      targets: [{ belt_id: b.id, label: b.label, tool: offer(b, 'start', 'word')!.tool }],
    });
  }
  return { ranking, runs, asks, info };
}

// ── Switches ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const isOff = (v: unknown) => String(v ?? '').trim().toLowerCase() === 'off';
/** Why bot orders are off, or null when they run. */
export function botOrdersOffReason(env: NodeJS.ProcessEnv = process.env): string | null {
  if (isOff(env.SOLOMON_BOT_ORDERS)) return 'SOLOMON_BOT_ORDERS=off';
  if (isOff(env.SOLOMON_FLOOR_LOOP)) return 'SOLOMON_FLOOR_LOOP=off';
  return null;
}
export const DEFAULT_IDLE_HOURS = 6;
export function botOrdersIdleMs(env: NodeJS.ProcessEnv = process.env): number {
  const h = Number(env.SOLOMON_BOT_ORDERS_IDLE_HOURS);
  return (Number.isFinite(h) && h > 0 ? h : DEFAULT_IDLE_HOURS) * 3_600_000;
}
/** Every worked CRM is the operator's own, so its asks go to the operator: the owner tenant's dock and turns. */
export const botOrdersAskTenant = (env: NodeJS.ProcessEnv = process.env) => roninCrmOwnerTenant(env);

// ── State (in memory, like the floor loop's retry map) ────────────────────────────────────────────────────────────────
interface CrmAsks { crm: { key: string; label: string; tenantId: string; webOrigin?: string | null }; asks: PlannedAsk[]; info: string[] }
const lastOrdered = new Map<string, number>();
const loggedAsks = new Map<string, Set<string>>();
let openAsks = new Map<string, CrmAsks>();
const announced = new Set<string>();
let announcement: { id: string; line: string; claimed: boolean } | null = null;
let lastBoardSig = '';
let lastSummary: string | null = null;
const listeners = new Set<() => void>();
export function __resetBotOrdersForTests(): void {
  lastOrdered.clear(); loggedAsks.clear(); openAsks = new Map(); announced.clear(); announcement = null; lastBoardSig = ''; lastSummary = null;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const clip = (s: string, n: number) => text(s, n);

/** One row on the tenant's hash-chained ledger. Throws when the ledger is down: callers decide whether that stops them. */
function ledgerRow(crm: { label: string; key: string; tenantId: string }, userId: string, request: Record<string, unknown>, response: Record<string, unknown>) {
  return appendLedger({
    tenantId: crm.tenantId, userId, recordType: 'ACTION',
    requestPayload: { kind: 'bot_order', origin: 'solomon-bot-orders', crm: crm.label, crmKey: crm.key, ...request },
    responsePayload: response,
  });
}
function ledgerQuiet(crm: { label: string; key: string; tenantId: string }, userId: string, request: Record<string, unknown>, response: Record<string, unknown>): string | null {
  try { return ledgerRow(crm, userId, request, response).id; } catch (error) {
    logger.warn('solomon-bot-orders', 'Ledger append failed; the CRM order log still has it', { crm: crm.label, error: errText(error) });
    return null;
  }
}

/** Write one entry to the CRM's order log. Never throws: a log that can't be written never undoes the order. */
async function orderLog(crm: FloorCrm, proto: BotOrderProtocol, tools: CrmTool[], entry: { order: BotOrderKind; belt_id: string; item_id?: string; outcome: OrderLogOutcome; note: string; receipt_id?: string | null }): Promise<boolean> {
  if (!proto.orderLog) return false;
  const tool = tools.find((t) => t.name === proto.orderLog);
  const args: Record<string, unknown> = { order: entry.order, belt_id: entry.belt_id, outcome: entry.outcome, note: clip(entry.note, 280) };
  if (entry.item_id) args.item_id = entry.item_id;
  if (entry.receipt_id) args.receipt_id = entry.receipt_id;
  // The log is bookkeeping: a log tool the CRM gates 'confirm' is never called on its own.
  if (!tool || crmGateFor(tool, args) === 'confirm') return false;
  try { await crm.callTool(proto.orderLog, args); return true; } catch (error) {
    logger.warn('solomon-bot-orders', 'Order log write failed', { crm: crm.label, order: entry.order, error: errText(error) });
    return false;
  }
}

/** Read the bot report. It runs unattended, so its tool must be gated 'read' or 'auto' — a 'confirm' report is never called. */
async function readReport(crm: FloorCrm, tools: CrmTool[], proto: BotOrderProtocol): Promise<BotReport> {
  const tool = tools.find((t) => t.name === proto.report);
  if (!tool || crmGateFor(tool, {}) === 'confirm') throw new Error(`${crm.label}'s ${BOT_ORDER_ROLES.report} tool waits for a yes, so it is not read unattended`);
  const report = parseBotReport(await crm.callTool(proto.report, {}));
  if (!report) throw new Error(`${crm.label}'s bot report came back unreadable`);
  return report;
}

/** What the CRM said, as an order-log outcome. A refusal the CRM states is 'refused'; anything else that failed is 'failed'. */
function outcomeOfData(data: unknown): { outcome: OrderLogOutcome; note: string } {
  const d = obj(data);
  const why = text(d.reason ?? d.note ?? d.error ?? d.message ?? '', 200);
  if (d.refused === true || d.outcome === 'refused' || d.status === 'refused') return { outcome: 'refused', note: why || 'the CRM refused it' };
  if (d.ok === false) return { outcome: 'refused', note: why || 'the CRM refused it' };
  return { outcome: 'done', note: why || text(d.status ?? 'done', 80) };
}
/** A refusal the CRM states comes back as an MCP isError result carrying {ok:false, note}; the bridge throws it as
 *  "<crm> <tool> failed: <that body>". That is the CRM saying no — 'refused', with its note. Anything else that threw
 *  (the transport, a timeout) is 'failed'. Neither is retried inside the window. */
export function outcomeOfError(error: unknown): { outcome: OrderLogOutcome; note: string } {
  const msg = errText(error);
  const at = msg.indexOf(' failed: ');
  const body = at >= 0 ? msg.slice(at + 9).trim() : '';
  if (body.startsWith('{')) {
    try {
      const d = obj(JSON.parse(body));
      if (d.ok === false || typeof d.note === 'string') return { outcome: 'refused', note: text(d.note ?? d.reason ?? d.error ?? 'the CRM refused it', 280) || 'the CRM refused it' };
    } catch { /* not the CRM's body */ }
  }
  return { outcome: 'failed', note: clip(msg, 200) };
}

// ── One CRM, one pass ─────────────────────────────────────────────────────────────────────────────────────────────────
export interface BotOrdersTickResult {
  crm: string; ok: boolean; error?: string;
  ordered: Array<{ order: BotOrderKind; belt_id: string; outcome: OrderLogOutcome | 'skipped'; note: string; receipt_id?: string | null }>;
  asks: PlannedAsk[]; info: string[];
}

/** Read one CRM's bot report, run the auto orders it earns, and hold its word-asks. Never throws. */
export async function runBotOrdersTick(crm: FloorCrm, opts: { nowMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<BotOrdersTickResult> {
  const nowMs = opts.nowMs ?? Date.now();
  const env = opts.env ?? process.env;
  const result: BotOrdersTickResult = { crm: crm.label, ok: false, ordered: [], asks: [], info: [] };
  let tools: CrmTool[];
  let proto: BotOrderProtocol | null;
  let report: BotReport;
  try {
    tools = await crm.catalog(nowMs);
    proto = resolveBotOrderProtocol(tools);
    if (!proto) return { ...result, error: `${crm.label} declares no ${BOT_ORDER_ROLES.report} tool, so its bots can't be read.` };
    report = await readReport(crm, tools, proto);
  } catch (error) {
    return { ...result, error: errText(error) };
  }
  const plan = planBotOrders(report, { nowMs, idleMs: botOrdersIdleMs(env), lastOrderedAt: (b) => lastOrdered.get(`${crm.key}::${b}`) });
  result.info.push(...plan.info);

  for (const run of plan.runs) {
    const args = { belt_id: run.belt_id };
    const tool = tools.find((t) => t.name === run.tool);
    // The report is data: it can only point at a tool the CRM itself declares floor.order, gated 'auto' for these args.
    const refused = !tool || !proto.orders.has(run.tool) ? `its run tool "${clip(run.tool, 60)}" is not one this CRM declares ${BOT_ORDER_ROLES.order}`
      : crmGateFor(tool, args) !== 'auto' ? `${run.tool} is not gated auto` : missingRequired(tool, args).length ? `${run.tool} needs ${missingRequired(tool, args).join(', ')}` : null;
    if (refused) { result.ordered.push({ order: 'run_batch', belt_id: run.belt_id, outcome: 'skipped', note: `Not run: ${refused}.` }); continue; }
    // Once per belt per window, whatever happens next: a failing belt is not hammered every tick.
    lastOrdered.set(`${crm.key}::${run.belt_id}`, nowMs);
    const why = run.idleMs === null ? 'it has never run' : `idle ${Math.round(run.idleMs / 3_600_000)} h`;
    let receipt: string;
    try {
      receipt = ledgerRow(crm, 'solomon-bot-orders', { order: 'run_batch', belt_id: run.belt_id, belt: run.label, tool: run.tool, gate: 'auto', reason: why }, { status: 'ordered' }).id;
    } catch (error) {
      // No receipt, no order.
      result.ordered.push({ order: 'run_batch', belt_id: run.belt_id, outcome: 'failed', note: `Not run: the ledger is unavailable (${clip(errText(error), 120)}).` });
      continue;
    }
    let out: { outcome: OrderLogOutcome; note: string };
    try { out = outcomeOfData(await crm.callTool(run.tool, args)); } catch (error) { out = outcomeOfError(error); }
    const note = out.outcome === 'done' ? `Solomon ran a batch on ${run.label} (${why}).` : `${run.label} batch ${out.outcome}: ${out.note}`;
    ledgerQuiet(crm, 'solomon-bot-orders', { order: 'run_batch', belt_id: run.belt_id, tool: run.tool, receipt_id: receipt }, { status: out.outcome, note });
    await orderLog(crm, proto, tools, { order: 'run_batch', belt_id: run.belt_id, outcome: out.outcome, note, receipt_id: receipt });
    result.ordered.push({ order: 'run_batch', belt_id: run.belt_id, outcome: out.outcome, note, receipt_id: receipt });
  }

  // Word-asks: only through tools the CRM declares floor.order. Each target is logged 'asked' once while it stays open.
  const asks: PlannedAsk[] = [];
  for (const ask of plan.asks) {
    if (ask.kind === 'station_tap') {
      // Not a CRM tool: the Station's own button, on the CRM's own web origin (never one the report names).
      const targets = ask.targets.filter((t) => t.station_tap && stationReviewUrl(crm.webOrigin, t.station_tap.path));
      if (targets.length) asks.push(targets.length === ask.targets.length ? ask : { ...ask, targets });
      else result.info.push(`${ask.targets[0]?.label ?? 'A belt'} has ${ask.targets.length} waiting for your own Approve in the Station.`);
      continue;
    }
    const targets = ask.targets.filter((t) => proto!.orders.has(t.tool) && tools.some((x) => x.name === t.tool));
    if (targets.length === ask.targets.length) asks.push(ask);
    else if (targets.length) asks.push({ ...ask, targets });
    if (targets.length < ask.targets.length) result.info.push(`${crm.label} named an order tool it does not declare ${BOT_ORDER_ROLES.order}; that ask was left out.`);
  }
  const seen = loggedAsks.get(crm.key) ?? new Set<string>();
  const open = new Set<string>();
  for (const ask of asks) {
    for (const t of ask.targets) {
      const k = `${ask.kind}:${t.belt_id}:${t.item_id ?? ''}`;
      open.add(k);
      if (seen.has(k)) continue;
      seen.add(k);
      const tap = ask.kind === 'station_tap';
      const note = tap ? `Waiting for the owner's own Approve in the Station: ${ask.line}` : `Waiting for the owner's word: ${ask.line}`;
      ledgerQuiet(crm, 'solomon-bot-orders', { order: ask.kind, belt_id: t.belt_id, item_id: t.item_id ?? null, tool: t.tool, gate: tap ? 'station_tap' : 'word' }, { status: 'asked', note });
      // The CRM's log knows four orders; a Station tap is an approve_gate the owner presses himself.
      await orderLog(crm, proto, tools, { order: tap ? 'approve_gate' : ask.kind as BotOrderKind, belt_id: t.belt_id, item_id: t.item_id, outcome: 'asked', note });
    }
  }
  for (const k of [...seen]) if (!open.has(k)) seen.delete(k);
  loggedAsks.set(crm.key, seen);
  openAsks.set(crm.key, { crm: { key: crm.key, label: crm.label, tenantId: crm.tenantId, webOrigin: crm.webOrigin ?? null }, asks, info: result.info });
  return { ...result, ok: true, asks };
}

// ── The board: the asks the owner sees (control dock) and the one line he hears ──────────────────────────────────────
export interface BotOrderAskView { askId: string; crm: string; kind: AskKind; line: string; targets: number }
export interface BotOrdersBoard { enabled: boolean; asks: BotOrderAskView[]; info: string[]; announce: { id: string; line: string } | null; at: string }

const askId = (crmKey: string, key: string) => `boa_${createHash('sha256').update(`${crmKey}\u0000${key}`).digest('hex').slice(0, 16)}`;
function boardAsks(): BotOrderAskView[] {
  const many = openAsks.size > 1;
  return [...openAsks.values()].flatMap((c) => c.asks.map((a) => ({
    askId: askId(c.crm.key, a.key), crm: c.crm.label, kind: a.kind, targets: a.targets.length,
    line: many ? `${c.crm.label}: ${a.line}` : a.line,
  })));
}
let lastBoard: BotOrdersBoard = { enabled: true, asks: [], info: [], announce: null, at: new Date(0).toISOString() };
/** The board as the dock shows it (operators only; the route and the event redact it for anyone else). */
export function botOrdersBoard(): BotOrdersBoard { return lastBoard; }
export function onBotOrdersChanged(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }

function publishBoard(env: NodeJS.ProcessEnv, enabled: boolean, nowMs: number): void {
  const asks = enabled ? boardAsks() : [];
  const info = enabled ? [...new Set([...openAsks.values()].flatMap((c) => c.info))] : [];
  const fresh = asks.filter((a) => !announced.has(a.askId));
  // At most one spoken line per pass, and only when there is something new to ask.
  if (fresh.length) {
    for (const a of asks) announced.add(a.askId);
    const others = asks.length - 1;
    const line = `${fresh[0]!.line}${others > 0 ? ` ${others === 1 ? 'One more ask is' : `${others} more asks are`} on the screen.` : ''}`;
    announcement = { id: `bo_${nowMs.toString(36)}_${fresh[0]!.askId.slice(4, 12)}`, line, claimed: false };
  }
  for (const id of [...announced]) if (!asks.some((a) => a.askId === id)) announced.delete(id);
  const announce = fresh.length && announcement ? { id: announcement.id, line: announcement.line } : null;
  const sig = JSON.stringify([enabled, asks, info]);
  lastBoard = { enabled, asks, info, announce: announcement && !announcement.claimed ? { id: announcement.id, line: announcement.line } : null, at: new Date(nowMs).toISOString() };
  if (sig === lastBoardSig && !announce) return;
  lastBoardSig = sig;
  for (const fn of [...listeners]) { try { fn(); } catch { /* a listener never breaks the pass */ } }
  const bus = getControlService<ControlSourceEventBus>(CS_KEYS.events);
  try { bus?.publish({ type: 'bot_orders.asks', tenantId: botOrdersAskTenant(env), at: lastBoard.at, data: { asks, info, announce, enabled } }); } catch (error) {
    logger.warn('solomon-bot-orders', 'Publishing the asks failed; they stay on the board', { error: errText(error) });
  }
}

/** The renderer that claims the pass's line speaks it; every other window stays quiet. Once per announcement. */
export function claimBotOrdersAnnouncement(id: string): string | null {
  if (!announcement || announcement.claimed || announcement.id !== String(id ?? '')) return null;
  announcement.claimed = true;
  lastBoard = { ...lastBoard, announce: null };
  return announcement.line;
}

/** One pass over every worked CRM's bots (the floor loop's CRMs and policy). Never throws. */
export async function runBotOrdersPass(opts: { env?: NodeJS.ProcessEnv; nowMs?: number } = {}): Promise<{ off: string | null; ticks: BotOrdersTickResult[]; skipped: string[]; board: BotOrdersBoard }> {
  const env = opts.env ?? process.env;
  const nowMs = opts.nowMs ?? Date.now();
  const off = botOrdersOffReason(env);
  if (off) {
    openAsks = new Map();
    publishBoard(env, false, nowMs);
    return { off, ticks: [], skipped: [], board: lastBoard };
  }
  const { crms, skipped } = floorCrms(env);
  const ticks: BotOrdersTickResult[] = [];
  const worked = new Set<string>();
  for (const crm of crms) {
    worked.add(crm.key);
    try { ticks.push(await runBotOrdersTick(crm, { nowMs, env })); } catch (error) { ticks.push({ crm: crm.label, ok: false, error: errText(error), ordered: [], asks: [], info: [] }); }
  }
  for (const key of [...openAsks.keys()]) if (!worked.has(key)) openAsks.delete(key);
  publishBoard(env, true, nowMs);
  const acted = ticks.flatMap((t) => t.ordered.filter((o) => o.outcome !== 'skipped'));
  if (acted.length) logger.audit('solomon-bot-orders', 'Bot orders pass', { ordered: acted.map((o) => ({ order: o.order, belt: o.belt_id, outcome: o.outcome })) });
  const summary = `Bot orders: ${ticks.map((t) => `${t.crm} ${t.ok ? `${t.asks.length} ask(s)` : `unread (${clip(t.error ?? '', 80)})`}`).join('; ') || 'no CRM to read'}.`;
  if (summary !== lastSummary) { logger.info('solomon-bot-orders', summary); lastSummary = summary; }
  return { off: null, ticks, skipped, board: lastBoard };
}

// ── The owner's word: "approve them" / "approve newsletter" / "start wholesale" → a broker proposal with a read-back ──
export type BotOrderWords = { kind: 'approve_all' } | { kind: 'approve_one'; name: string } | { kind: 'start'; name: string };
const norm = (s: string) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/[-_]+/g, ' ')
  .replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim();
/** Cheap, model-free: does this utterance even look like an answer to a bot ask? (The interceptor's pre-check.) */
export const BOT_ORDER_WORD_CUE = /^\s*(?:(?:hey|ok|okay)\s+)?(?:solomon[\s,]+)?(?:please\s+)?(?:yes[\s,]+)?(?:approve|start|turn\s+on|switch\s+on|restart|resume|turn\s+\S+(?:\s+\S+)?\s+on)\b/i;

export function parseBotOrderWords(utterance: string): BotOrderWords | null {
  const t = norm(utterance).replace(/^(?:(?:hey|ok|okay) )?(?:solomon )?(?:please )?(?:yes )?/, '').replace(/(?: (?:please|now|thanks|thank you|solomon))+$/, '').trim();
  if (!t || t.split(' ').length > 8) return null;
  if (/^approve (?:them|those|these|all|everything|them all|all of them|all (?:the |of the )?batch(?:es)?|the batch(?:es)?|both)$/.test(t)) return { kind: 'approve_all' };
  let m = /^approve (?:the )?(.+?)(?: (?:batch(?:es)?|one|belt|bot|bots))?$/.exec(t);
  if (m) return { kind: 'approve_one', name: m[1]!.trim() };
  m = /^(?:start|turn on|switch on|restart|resume) (?:the )?(.+?)(?: (?:belt|bot|bots|line|engine))?(?: (?:back )?up| again| back on)?$/.exec(t) ?? /^turn (?:the )?(.+?)(?: (?:belt|bot|bots|line|engine))? (?:back )?on$/.exec(t);
  if (m) return { kind: 'start', name: m[1]!.trim() };
  return null;
}

const words = (s: string) => norm(s).split(' ').filter(Boolean);
/** Does a spoken name pick this label/id? Whole words: "wholesale" picks "Wholesale RE"; "sale" does not. */
function namePicks(name: string, ...candidates: Array<string | undefined>): boolean {
  const said = words(name);
  if (!said.length) return false;
  return candidates.some((c) => {
    const w = c ? words(c) : [];
    if (!w.length) return false;
    const has = (a: string[], b: string[]) => b.every((x) => a.includes(x));
    return has(w, said) || has(said, w);
  });
}

interface Match { crm: CrmAsks['crm']; kind: AskKind; targets: AskTarget[]; ask: PlannedAsk }
function matchWords(w: BotOrderWords): { match: Match } | { which: string } | null {
  const all = [...openAsks.values()];
  if (w.kind === 'approve_all') {
    const hits = all.flatMap((c) => c.asks.filter((a) => a.kind === 'approve_gate').map((a) => ({ crm: c.crm, kind: a.kind, targets: a.targets, ask: a })));
    if (!hits.length) {
      // A send or a publish is never released in bulk: each is read on screen and pressed on its own.
      const tap = all.flatMap((c) => c.asks.filter((a) => a.kind === 'station_tap'))[0];
      return tap ? { which: `Those wait for your own Approve in the Station, one at a time. Say 'approve ${spokenName(tap.targets[0]!.label)}' and I'll open it on your screen.` } : null;
    }
    if (hits.length > 1) return { which: `Which CRM's batches? ${list(hits.map((h) => h.crm.label))}.` };
    return { match: hits[0]! };
  }
  const kinds: AskKind[] = w.kind === 'start' ? ['start'] : ['approve_gate', 'station_tap'];
  const hits: Match[] = [];
  for (const c of all) for (const a of c.asks.filter((x) => kinds.includes(x.kind))) {
    const targets = a.targets.filter((t) => namePicks(w.name, t.label, t.belt_id, t.title));
    if (targets.length) hits.push({ crm: c.crm, kind: a.kind, targets, ask: a });
  }
  if (!hits.length) return null;
  const belts = new Set(hits.flatMap((h) => h.targets.map((t) => `${h.crm.key}::${t.belt_id}`)));
  if (belts.size > 1) return { which: `Which one? ${list([...new Set(hits.flatMap((h) => h.targets.map((t) => (all.length > 1 ? `${t.label} (${h.crm.label})` : t.label))))])}.` };
  // A Station tap is one item at a time: the oldest first.
  if (hits[0]!.kind === 'station_tap') return { match: { ...hits[0]!, targets: hits[0]!.targets.slice(0, 1) } };
  return { match: hits[0]! };
}

export const BOT_ORDERS_ORIGIN = 'bot-orders';
export const BOT_ORDER_TOOL_ID = 'bot_orders.order';
export const BOT_ORDER_UNAVAILABLE_LINE = "I couldn't put that order through: the confirmation step isn't available right now, so nothing was ordered.";
/** Five or more releases at once is a bulk action: the two-word challenge, like any bulk send. */
export const BULK_APPROVALS = 5;

export function botOrderDescriptor(tier: RiskTier, kind: 'approve_gate' | 'start'): ToolDescriptor {
  return {
    toolId: BOT_ORDER_TOOL_ID, providerId: 'bot-orders', source: 'system', title: 'Order a CRM bot',
    description: 'Give one of the CRM\'s bots an order the owner approved by word (start a paused belt, approve batches at the review gate).',
    inputSchema: { type: 'object', required: ['crmKey', 'order', 'targets', 'words'], properties: { crmKey: { type: 'string' }, crm: { type: 'string' }, order: { type: 'string' }, targets: { type: 'array' }, words: { type: 'string' } } },
    riskTier: tier, actionClass: `bot_orders.${kind}`, reversible: kind === 'start', externalWrite: true, movesMoney: false,
    touchesPrivateData: true, untrustedDescription: false, enabled: true, keywords: ['bot', 'belt', 'approve', 'start'], verbs: ['approve', 'start'], latencyClass: 'fast',
  };
}

/** The read-back. Worded with 'release', never 'approve': the broker quotes any summary that carries a reply phrase. */
function readBack(m: Match): string {
  if (m.kind === 'start') {
    const inv = m.ask.inventory;
    return `Start ${m.targets[0]!.label} in ${m.crm.label}${inv ? ` — ${fmtCount(inv.count)} ${inv.label}` : ''}.`;
  }
  if (m.targets.length === 1) return `Release the ${m.targets[0]!.label} batch${m.targets[0]!.title ? ` "${m.targets[0]!.title}"` : ''} from your review gate in ${m.crm.label}.`;
  return `Release ${m.targets.length} batches waiting at your review gate in ${m.crm.label}: ${list([...new Set(m.targets.map((t) => t.label))])}.`;
}

const handled = (spoken: string, status: string, extra: Partial<ControlTurnResultWithMeta> = {}): ControlTurnResultWithMeta =>
  ({ handled: true, kind: 'agent', spoken, executed: false, verified: false, status, proposal: null, runId: null, ...extra });

const wiredBrokers = new WeakSet<object>();
/** Idempotent: the 'bot-orders' continuation is registered once per broker (authority/register.ts also does it). */
export function ensureBotOrderContinuation(broker: ActionBroker): void {
  if (wiredBrokers.has(broker as object)) return;
  broker.registerContinuation(BOT_ORDERS_ORIGIN, runConfirmedBotOrder as never);
  wiredBrokers.add(broker as object);
}

/**
 * If the owner's words answer an open bot ask, propose that order (read-back, origin 'bot-orders') and return the turn;
 * otherwise null — the turn carries on as before. Only a principal that can authorize gets a proposal.
 */
export async function interceptBotOrderWord(input: { tenantId: string; userId: string; conversationId: string | null; utterance: string; mode: 'voice' | 'text'; principal: Principal }, broker: ActionBroker | undefined, env: NodeJS.ProcessEnv = process.env): Promise<ControlTurnResultWithMeta | null> {
  if (botOrdersOffReason(env) || !openAsks.size) return null;
  if (input.tenantId !== botOrdersAskTenant(env)) return null;
  const said = parseBotOrderWords(input.utterance);
  if (!said) return null;
  const found = matchWords(said);
  if (!found) return null;
  if (!canAuthorize(input.principal)) {
    appendTurnDecisionLedger({ tenantId: input.tenantId, userId: input.userId, event: 'owner_required', principal: input.principal, utterance: input.utterance, conversationId: input.conversationId, status: 'OWNER_REQUIRED', reason: 'bot_order_needs_owner', detail: { toolId: BOT_ORDER_TOOL_ID } });
    return { ...handled(ownerRequiredLine(input.mode, 'action'), 'NEEDS_OWNER'), kind: 'owner_required' };
  }
  if ('which' in found) return handled(found.which, 'NEEDS_INFO');
  if (!broker) return handled(BOT_ORDER_UNAVAILABLE_LINE, 'REFUSED');
  const m = found.match;
  if (m.kind === 'station_tap') {
    const t = m.targets[0]!;
    const r = await showAndProposeStationPress({
      tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, principal: input.principal,
      crm: { key: m.crm.key, label: m.crm.label, webOrigin: m.crm.webOrigin ?? null }, belt: { id: t.belt_id, label: t.label },
      item: { id: t.item_id ?? '', title: t.title ?? '' }, tap: t.station_tap!,
    });
    if (r.kind === 'PROPOSED') return handled(r.spoken, 'AWAITING_CONFIRMATION', { proposal: r.decision.proposal, runId: r.decision.proposal.runId ?? null, meta: { tier: r.decision.proposal.riskTier, plannerSource: 'grammar', plannerModel: null } });
    if (r.kind === 'NEEDS_OWNER') return { ...handled(r.spoken, 'NEEDS_OWNER'), kind: 'owner_required' };
    return handled(r.spoken, r.kind);
  }
  const tier: RiskTier = m.kind === 'approve_gate' && m.targets.length >= BULK_APPROVALS ? 'RED' : 'YELLOW';
  const descriptor = botOrderDescriptor(tier, m.kind);
  const verdict: EffectVerdict = { tier, reasons: ['bot_order', `order:${m.kind}`, `targets:${m.targets.length}`], reversible: m.kind === 'start', externalWrite: true, movesMoney: false, actionClass: descriptor.actionClass };
  const spokenWords = clip(input.utterance, 200);
  ensureBotOrderContinuation(broker);
  let decision;
  try {
    decision = await broker.propose({
      tenantId: input.tenantId, userId: input.userId, conversationId: input.conversationId, origin: BOT_ORDERS_ORIGIN, runId: null,
      toolCall: { toolId: BOT_ORDER_TOOL_ID, args: { crmKey: m.crm.key, crm: m.crm.label, order: m.kind, targets: m.targets.map((t) => ({ belt_id: t.belt_id, label: t.label, tool: t.tool, ...(t.item_id ? { item_id: t.item_id, title: t.title ?? '' } : {}) })), words: spokenWords } },
      // The ids come from the owner's own CRM report and were picked by his words; the CRM re-checks every one.
      descriptor, verdict, summary: readBack(m), requester: input.principal, plannerSource: 'grammar', untrustedInputsUsed: false,
    });
  } catch (error) {
    logger.warn('solomon-bot-orders', 'Bot order proposal failed; nothing was ordered', { error: errText(error) });
    return handled(BOT_ORDER_UNAVAILABLE_LINE, 'FAILED');
  }
  switch (decision.kind) {
    case 'PROPOSED':
      return handled(decision.spoken, 'AWAITING_CONFIRMATION', { proposal: decision.proposal, runId: decision.proposal.runId ?? null, meta: { tier: decision.proposal.riskTier, plannerSource: 'grammar', plannerModel: null } });
    case 'AUTO_APPROVED':
      // Never expected (YELLOW or above). If a broker does it anyway the order is NOT run on an auto approval.
      try { await broker.markOutcome({ tenantId: input.tenantId, proposalId: null, approvalId: decision.approvalId, actionClass: descriptor.actionClass, status: 'FAILED', verified: false, detail: 'bot_order_never_auto_approved' }); } catch { /* refused regardless */ }
      return handled("I didn't order that: a bot order runs only after you hear it read back and say yes.", 'REFUSED');
    case 'NEEDS_OWNER':
      return { ...handled(decision.spoken, 'NEEDS_OWNER'), kind: 'owner_required' };
    default:
      return handled(decision.spoken || "I didn't order that.", 'REFUSED');
  }
}

// ── The confirmed order (the broker runs this once, after the owner's "yes, go ahead") ───────────────────────────────
const WORD_PRINCIPALS = new Set(['owner_voice', 'operator_typed']);
interface ProposedTarget { belt_id: string; label: string; tool: string; item_id?: string; title?: string }

export async function runConfirmedBotOrder(proposal: ActionProposal, approvalId: string, principal: Principal, ctx?: { signal?: AbortSignal }): Promise<ContinuationResult> {
  const env = process.env;
  if (!principal || !WORD_PRINCIPALS.has(principal.kind) || !canAuthorize(principal)) {
    return { spoken: 'Only your own word approves a bot order, so nothing was ordered.', status: 'REFUSED', verified: false };
  }
  const off = botOrdersOffReason(env);
  if (off) return { spoken: `Bot orders are switched off (${off}), so nothing was ordered.`, status: 'REFUSED', verified: false };
  const args = obj(proposal.toolCall?.args);
  const order = args.order === 'start' || args.order === 'approve_gate' ? args.order : null;
  const targets: ProposedTarget[] = (Array.isArray(args.targets) ? args.targets as unknown[] : []).map((t) => obj(t))
    .map((t) => ({ belt_id: text(t.belt_id, 80), label: text(t.label, 60), tool: text(t.tool, 120), ...(t.item_id ? { item_id: text(t.item_id, 80), title: text(t.title, 120) } : {}) }))
    .filter((t) => t.belt_id && t.tool);
  const spokenWords = clip(String(args.words ?? ''), 200);
  if (!order || !targets.length || !spokenWords) return { spoken: 'That order was incomplete, so nothing was ordered.', status: 'FAILED', verified: false };
  // The broker's approval is single use: spent here, once, so a replayed continuation orders nothing.
  const spent = getControlService<ActionBroker>(CS_KEYS.broker)?.consumeApproval({ tenantId: proposal.tenantId, approvalId, toolId: proposal.toolCall.toolId, argsHash: proposal.argsHash });
  if (!spent?.ok) return { spoken: `That approval can't be used (${spent?.reason ?? 'no confirmation authority'}), so nothing was ordered.`, status: 'REFUSED', verified: false };
  const crm = floorCrms(env).crms.find((c) => c.key === String(args.crmKey ?? ''));
  if (!crm) return { spoken: `${text(args.crm, 60) || 'That CRM'} isn't connected any more, so nothing was ordered.`, status: 'FAILED', verified: false };

  let tools: CrmTool[];
  let proto: BotOrderProtocol | null;
  let before: BotReport;
  try {
    tools = await crm.catalog(Date.now());
    proto = resolveBotOrderProtocol(tools);
    if (!proto) throw new Error(`${crm.label} no longer declares ${BOT_ORDER_ROLES.report}`);
    before = await readReport(crm, tools, proto);
  } catch (error) {
    return { spoken: `I couldn't read ${crm.label}'s bots, so nothing was ordered: ${clip(errText(error), 160)}.`, status: 'FAILED', verified: false };
  }

  const outcomes: Array<{ target: ProposedTarget; outcome: OrderLogOutcome; note: string; receipt_id: string | null }> = [];
  for (const target of targets) {
    const belt = before.belts.find((b) => b.id === target.belt_id);
    const offered = belt?.orders.find((o) => o.order === order && o.tool === target.tool && o.gate === 'word');
    const still = order === 'start' ? belt && !belt.on : belt?.waiting_on_owner.some((w) => w.item_id === target.item_id);
    const tool = tools.find((t) => t.name === target.tool);
    const stale = !belt ? 'that belt is gone from the report'
      : !tool || !proto.orders.has(target.tool) || !offered ? `${target.tool} is not an order this CRM offers for it`
        : !still ? (order === 'start' ? 'it is already running' : 'it is no longer waiting for you') : null;
    if (stale) {
      const note = `Not run: ${stale}.`;
      ledgerQuiet(crm, principal.userId || 'owner', { order, belt_id: target.belt_id, item_id: target.item_id ?? null, tool: target.tool, proposalId: proposal.proposalId }, { status: 'failed', note });
      await orderLog(crm, proto, tools, { order, belt_id: target.belt_id, item_id: target.item_id, outcome: 'failed', note });
      outcomes.push({ target, outcome: 'failed', note, receipt_id: null });
      continue;
    }
    if (ctx?.signal?.aborted) { outcomes.push({ target, outcome: 'failed', note: 'Stopped before it ran (stand-down).', receipt_id: null }); continue; }
    const approvedAt = Math.floor(Date.now() / 1000); // unix SECONDS
    // One receipt per order, derived from the one approval: the CRM spends each receipt once (one word, one order), so
    // "approve them" carries a receipt per batch. Recorded on the ledger — with the parent approval — before it runs.
    const receipt = `${approvalId}:${target.item_id ?? target.belt_id}`;
    try {
      ledgerRow(crm, principal.userId || 'owner', {
        order, belt_id: target.belt_id, item_id: target.item_id ?? null, tool: target.tool, gate: 'word',
        principal: principal.kind, words: spokenWords, approved_at: approvedAt, receipt_id: receipt, approvalId, proposalId: proposal.proposalId,
      }, { status: 'approved' });
    } catch (error) {
      outcomes.push({ target, outcome: 'failed', note: `Not run: no ledger receipt (${clip(errText(error), 120)}).`, receipt_id: null });
      continue;
    }
    const approval = { principal: principal.kind, words: spokenWords, approved_at: approvedAt, receipt_id: receipt };
    const callArgs: Record<string, unknown> = order === 'start' ? { belt_id: target.belt_id, approval } : { item_id: target.item_id, approval };
    let out: { outcome: OrderLogOutcome; note: string };
    try { out = outcomeOfData(await crm.callTool(target.tool, callArgs)); } catch (error) { out = outcomeOfError(error); }
    const what = order === 'start' ? `Started ${target.label}` : `Approved ${target.label}${target.title ? ` "${target.title}"` : ''}`;
    const note = out.outcome === 'done' ? `${what} on the owner's word ("${spokenWords}").` : `${out.outcome === 'refused' ? 'Refused' : 'Failed'}: ${out.note}`;
    ledgerQuiet(crm, principal.userId || 'owner', { order, belt_id: target.belt_id, item_id: target.item_id ?? null, tool: target.tool, receipt_id: receipt }, { status: out.outcome, note });
    await orderLog(crm, proto, tools, { order, belt_id: target.belt_id, item_id: target.item_id, outcome: out.outcome, note, receipt_id: receipt });
    outcomes.push({ target, outcome: out.outcome, note: out.outcome === 'done' ? note : out.note, receipt_id: receipt });
  }

  // Verified only when the CRM's own report shows it: the belt running, the batches gone from the review gate.
  const done = outcomes.filter((o) => o.outcome === 'done');
  let verified = false;
  if (done.length) {
    try {
      const after = await readReport(crm, tools, proto);
      verified = done.length === outcomes.length && done.every((o) => {
        const belt = after.belts.find((b) => b.id === o.target.belt_id);
        return order === 'start' ? belt?.on === true : !!belt && !belt.waiting_on_owner.some((w) => w.item_id === o.target.item_id);
      });
    } catch { verified = false; }
  }
  // The answered targets leave the board; the next pass re-reads the report either way.
  const held = openAsks.get(crm.key);
  if (held && done.length) {
    const gone = new Set(done.map((o) => `${o.target.belt_id}:${o.target.item_id ?? ''}`));
    held.asks = held.asks.map((a) => (a.kind === order ? { ...a, targets: a.targets.filter((t) => !gone.has(`${t.belt_id}:${t.item_id ?? ''}`)) } : a)).filter((a) => a.targets.length);
    publishBoard(env, true, Date.now());
  }
  const names = (xs: typeof outcomes) => list([...new Set(xs.map((o) => o.target.label))]);
  const failed = outcomes.filter((o) => o.outcome !== 'done');
  const head = !done.length ? '' : order === 'start' ? `Started ${names(done)} in ${crm.label}.` : `Approved ${done.length === 1 ? `the ${names(done)} batch` : `${done.length} batches (${names(done)})`} in ${crm.label}.`;
  const tail = failed.length ? ` ${failed.length === outcomes.length ? 'Nothing went through' : `${failed.length} didn't go through`}: ${failed.map((o) => `${o.target.label} — ${o.note.replace(/[.\s]+$/, '')}`).join('; ').slice(0, 220)}.` : '';
  const unverified = done.length && !verified && !failed.length ? ` ${crm.label} hasn't shown it in its report yet.` : '';
  return { spoken: `${head}${tail}${unverified}`.trim(), status: done.length ? 'EXECUTED' : 'FAILED', verified, data: { outcomes: outcomes.map((o) => ({ belt_id: o.target.belt_id, item_id: o.target.item_id ?? null, outcome: o.outcome, receipt_id: o.receipt_id })) } };
}
