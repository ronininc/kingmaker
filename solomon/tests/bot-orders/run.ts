#!/usr/bin/env tsx
/**
 * BOT ORDERS — the CRM's bots carry data to Solomon; Solomon gives them marching orders (fake CRM over MCP; no network,
 * no model). The fake CRM names nothing the Ronin way: every tool is found by the role it declares.
 *
 *   BO-01  the bot report, the order tools and the order log are found by declared role (and the log by its shape)
 *          under non-Ronin names; a tool merely NAMED like a report, with no role, is never used
 *   BO-02  the pure planner: belts ranked by money potential; run_batch only for an ON, supplied, idle belt; one
 *          consolidated approve ask; start asks biggest stock first; starved → information; never a stop; idle window
 *          env-tunable
 *   BO-03  a pass runs run_batch (auto) once per belt per window — not every tick, even when the CRM lags — and never
 *          a tool the CRM does not declare floor.order (a price tool the report points at is refused)
 *   BO-04  word-asks are created, NOT executed: the start/approve tools are never called by a pass; each ask is
 *          logged 'asked' once while it stays open
 *   BO-05  operator_typed: "start wholesale" → a YELLOW read-back proposal (origin bot-orders), nothing run; "yes, go
 *          ahead" runs the CRM's start with approval {principal, words, approved_at, receipt_id}; the receipt is the
 *          ledger row; the order log says done with that receipt; verified from the CRM's own report
 *   BO-06  owner_voice: "approve them" → one proposal for the three waiting batches; one went stale in the CRM before
 *          the yes → two released (each its own receipt), the stale one logged failed, never called
 *   BO-06b five or more releases at once is RED (the two-word challenge), like any bulk send; "cancel" runs nothing
 *   BO-07  an unverified voice, a local program and no principal never get a proposal; an unverified "yes, go ahead"
 *          is NEEDS_OWNER; the continuation itself refuses an unverified principal
 *   BO-01b the Ronin CRM's own listing (station_*) resolves the same way; its report is read when gated read OR auto,
 *          never when gated confirm
 *   BO-03b a run_batch the CRM refuses (MCP isError carrying {ok:false, note}) is 'refused' with that note, not a
 *          transport failure, and is not retried inside the window
 *   BO-08  a refusal the CRM states is logged 'refused', not done
 *   BO-15  receipts are single use: one approval spends once in Solomon (a replay orders nothing), each order it carries
 *          gets its own receipt "<approval>:<item|belt>", and a receipt the CRM already spent is refused, logged with
 *          the CRM's note, never retried
 *   BO-09  the CRM order log holds every order and outcome (done / asked / refused / failed) with receipts
 *   BO-10  the hash-chained ledger holds ordered / done / asked / approved rows and the chain verifies
 *   BO-11  a client's CRM is never read or ordered (default-deny), like the floor loop
 *   BO-12  the asks ride the control event bus to the owner's tenant with ONE spoken line, only when something is new;
 *          the line is claimed once; the /api/bot-orders board shows them to the owner's tenant only
 *   BO-13  off switch: SOLOMON_BOT_ORDERS=off (and SOLOMON_FLOOR_LOOP=off) reads nothing, orders nothing, clears the
 *          asks, and the owner's words fall through unclaimed
 *   BO-14  source: the lane names no CRM tool; the interceptor's pre-check matches the lane's; the voice bridge never
 *          picks a floor.order tool
 *
 * Run: npm run test:bot-orders
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrapMetaGovernanceStorage, createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-bot-orders-');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_BOT_ORDERS;
delete process.env.SOLOMON_FLOOR_LOOP;
delete process.env.SOLOMON_BOT_ORDERS_IDLE_HOURS;
delete process.env.RONIN_CRM_MCP_TOKEN;
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../..');

const harness = createResultsHarness('BOT ORDERS — Solomon gives the CRM bots marching orders');
const check = harness.check;

// ── The fake CRM ──────────────────────────────────────────────────────────────────────────────────────────────────
const H = 3_600_000;
const T0 = Date.UTC(2026, 9, 6, 15, 0, 0);
const role = (name: string, r: string | null, gate: 'read' | 'auto' | 'confirm', properties: Record<string, unknown>, required: string[] = []) => ({
  name, description: `${name} (fake)`, inputSchema: { type: 'object', properties, required },
  annotations: { readOnlyHint: gate === 'read' }, _meta: { 'solomon/gate': gate, ...(r ? { 'solomon/role': r } : {}) },
});
const TOOLS = [
  role('acme_bot_board', 'floor.bot_report', 'read', {}),
  role('station_bot_report', null, 'read', {}), // named like a report, declares no role: never used
  role('acme_belt_kick', 'floor.order', 'auto', { belt_id: { type: 'string' } }, ['belt_id']),
  role('acme_belt_switch', 'floor.order', 'confirm', { belt_id: { type: 'string' }, approval: { type: 'object' } }, ['belt_id', 'approval']),
  role('acme_gate_release', 'floor.order', 'confirm', { item_id: { type: 'string' }, approval: { type: 'object' } }, ['item_id', 'approval']),
  role('acme_set_prices', null, 'auto', { belt_id: { type: 'string' } }),
  role('acme_job_progress', 'floor.settle', 'auto', { job: { type: 'string' }, status: { type: 'string' } }),
  role('acme_order_ledger', 'floor.settle', 'auto', { order: { type: 'string' }, belt_id: { type: 'string' }, item_id: { type: 'string' }, outcome: { type: 'string' }, note: { type: 'string' }, receipt_id: { type: 'string' } }, ['order', 'belt_id', 'outcome']),
  role('acme_jobs_waiting', 'floor.work_queue', 'read', { limit: { type: 'number' } }),
];
const sec = (ms: number) => Math.floor(ms / 1000);
const offers = (o: Array<[string, string, string]>) => o.map(([order, tool, gate]) => ({ order, tool, gate }));
function freshBelts() {
  // Shaped like the CRM's station_bot_report (ronininc-crm worker/station/solomon-orders.ts): an item at the owner's gate
  // is an open batch (state at_gate), so that belt is not due; inventory labels are the CRM's own words.
  return [
    { id: 'newsletter', label: 'Newsletter', on: true, started_by: 'owner', last_run_at: sec(T0 - 10 * H), runs_24h: { done: 3, failed: 0, blocked: 0 }, items_by_state: { at_gate: 1, won: 6 },
      waiting_on_owner: [{ item_id: 'n1', title: 'October issue', stage: 'review', since: sec(T0 - 2 * H) }], starved: null, inventory: null, money: { revenue_cents: 0, cost_cents: 0 },
      orders: offers([['run_batch', 'acme_belt_kick', 'auto'], ['stop', 'acme_belt_switch', 'word'], ['approve_gate', 'acme_gate_release', 'word']]) },
    { id: 'content-studio', label: 'Content Studio', on: true, started_by: 'owner', last_run_at: sec(T0 - 10 * H), runs_24h: { done: 2, failed: 0, blocked: 0 }, items_by_state: { at_gate: 1 },
      waiting_on_owner: [{ item_id: 'c1', title: 'Reel: roofers', stage: 'review', since: sec(T0 - 3 * H) }], starved: null, inventory: null, money: { revenue_cents: 5000, cost_cents: 1000 },
      orders: offers([['run_batch', 'acme_belt_kick', 'auto'], ['approve_gate', 'acme_gate_release', 'word']]) },
    { id: 'auto-blog', label: 'Auto Blog', on: true, started_by: 'owner', last_run_at: null, runs_24h: { done: 1, failed: 0, blocked: 0 }, items_by_state: { at_gate: 1 },
      waiting_on_owner: [{ item_id: 'b1', title: 'Post: 5 tips', stage: 'review', since: sec(T0 - 4 * H) }], starved: null, inventory: null, money: { revenue_cents: 0, cost_cents: 0 },
      orders: offers([['run_batch', 'acme_belt_kick', 'auto'], ['approve_gate', 'acme_gate_release', 'word']]) },
    { id: 'dispatch', label: 'The Ronin Dispatch', on: true, started_by: 'owner', last_run_at: sec(T0 - 10 * H), runs_24h: { done: 3, failed: 0, blocked: 0 }, items_by_state: { won: 3, lost: 1 },
      waiting_on_owner: [], starved: null, inventory: null, money: { revenue_cents: 0, cost_cents: 0 },
      orders: offers([['run_batch', 'acme_belt_kick', 'auto'], ['stop', 'acme_belt_switch', 'word']]) },
    { id: 'car-flipper', label: 'Car Flipper', on: true, started_by: 'owner', last_run_at: null, runs_24h: { done: 0, failed: 0, blocked: 0 }, items_by_state: {},
      waiting_on_owner: [], starved: null, inventory: null, money: { revenue_cents: 0, cost_cents: 0 },
      orders: offers([['run_batch', 'acme_belt_kick', 'auto'], ['stop', 'acme_belt_switch', 'word']]) },
    { id: 'ebay', label: 'eBay', on: true, started_by: 'owner', last_run_at: null, runs_24h: { done: 0, failed: 0, blocked: 0 }, items_by_state: { moving: 1 },
      waiting_on_owner: [], starved: null, inventory: null, money: { revenue_cents: 0, cost_cents: 0 },
      orders: offers([['run_batch', 'acme_belt_kick', 'auto'], ['stop', 'acme_belt_switch', 'word']]) },
    { id: 'lead-hunter', label: 'Lead Hunter', on: true, started_by: 'owner', last_run_at: null, runs_24h: { done: 0, failed: 0, blocked: 2 }, items_by_state: { lost: 2 },
      waiting_on_owner: [], starved: { reason: 'Closed — no ZIP codes left to search' }, inventory: null, money: { revenue_cents: 0, cost_cents: 0 },
      orders: offers([['run_batch', 'acme_belt_kick', 'auto']]) },
    { id: 'wholesale-re', label: 'Wholesale RE', on: false, started_by: null, last_run_at: sec(T0 - 400 * H), runs_24h: { done: 0, failed: 0, blocked: 0 }, items_by_state: {},
      waiting_on_owner: [], starved: null, inventory: { label: 'RE deals in play', count: 3446 }, money: { revenue_cents: 0, cost_cents: 0 },
      orders: offers([['start', 'acme_belt_switch', 'word']]) },
    { id: 'store', label: 'Store', on: false, started_by: null, last_run_at: null, runs_24h: { done: 0, failed: 0, blocked: 0 }, items_by_state: {},
      waiting_on_owner: [], starved: null, inventory: { label: 'active products', count: 120 }, money: { revenue_cents: 0, cost_cents: 0 },
      orders: offers([['start', 'acme_belt_switch', 'word']]) },
    // The report points a run order at a PRICE tool the CRM does not declare floor.order: it must never be called.
    { id: 'pricing', label: 'Pricing', on: true, started_by: 'owner', last_run_at: null, runs_24h: { done: 0, failed: 0, blocked: 0 }, items_by_state: {},
      waiting_on_owner: [], starved: null, inventory: null, money: { revenue_cents: 0, cost_cents: 0 },
      orders: offers([['run_batch', 'acme_set_prices', 'auto']]) },
  ];
}
let belts = freshBelts();
let refuseNext: string | null = null;
/** Receipts the CRM has already spent (its station_word_receipts table), plus ones a test marks as spent beforehand. */
const spentReceipts = new Set<string>();
let alreadySpent: (receipt: string) => boolean = () => false;
const calls: Array<{ tool: string; args: Record<string, any> }> = [];
const named = (n: string) => calls.filter((c) => c.tool === n);
const ok = (v: unknown) => ({ ok: true, isError: false, error: null, result: { content: [{ type: 'text', text: JSON.stringify(v) }] } });
/** The CRM says no the way the real one does: an MCP isError result carrying { ok: false, note }. */
const refused = (v: Record<string, unknown>) => ({ ok: true, isError: true, error: null, result: { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, ...v }, null, 2) }] } });
function approvalProblem(a: any): string | null {
  if (!a || typeof a !== 'object') return "This order needs the owner's word.";
  if (a.principal !== 'owner_voice' && a.principal !== 'operator_typed') return `Approval principal "${a.principal}" is not the owner's word.`;
  if (typeof a.words !== 'string' || !a.words) return 'Malformed approval — words must be what the owner said.';
  if (typeof a.receipt_id !== 'string' || !a.receipt_id) return 'Malformed approval — receipt_id must be 1–200 printable characters.';
  if (typeof a.approved_at !== 'number' || a.approved_at > 1e12 || Math.abs(a.approved_at - Date.now() / 1000) > 900) return 'Approval is stale or not in unix seconds.';
  if (spentReceipts.has(a.receipt_id) || alreadySpent(a.receipt_id)) return `Receipt ${a.receipt_id} was already used — each owner's word carries one order. Ask the owner again.`;
  spentReceipts.add(a.receipt_id);
  return null;
}
const crmConnection = {
  async listTools() { return { ok: true, tools: TOOLS, toolCount: TOOLS.length, error: null, errorCode: null } as never; },
  async callTool(tool: string, args: Record<string, any> = {}) {
    calls.push({ tool, args });
    switch (tool) {
      case 'acme_bot_board': return ok({ generated_at: sec(Date.now()), belts, checkin: null }) as never;
      case 'acme_belt_kick':
        // The CRM's own once-per-hour rule, said its way.
        if (args.belt_id === 'car-flipper') return refused({ belt_id: args.belt_id, note: 'Solomon already ordered a batch on Car Flipper 12 min ago — one per belt per hour.' }) as never;
        return ok({ ok: true, belt_id: args.belt_id, item_id: `it_${args.belt_id}`, note: 'Batch at_gate at Review after 3 step(s)' }) as never;
      case 'acme_belt_switch': {
        if (refuseNext) { const note = refuseNext; refuseNext = null; return refused({ belt_id: args.belt_id, note }) as never; }
        const bad = approvalProblem(args.approval);
        if (bad) return refused({ belt_id: args.belt_id, note: bad }) as never;
        const belt = belts.find((b) => b.id === args.belt_id);
        if (belt) belt.on = true;
        return ok({ ok: true, belt_id: args.belt_id, note: `${belt?.label} is ON — started on the owner's word.` }) as never;
      }
      case 'acme_gate_release': {
        const bad = approvalProblem(args.approval);
        if (bad) return refused({ item_id: args.item_id, note: bad }) as never;
        for (const b of belts) b.waiting_on_owner = b.waiting_on_owner.filter((w) => w.item_id !== args.item_id);
        return ok({ ok: true, item_id: args.item_id, state: 'approved', note: "Approved on the owner's word." }) as never;
      }
      default: return ok({ ok: true }) as never;
    }
  },
};

async function main() {
  harness.start();
  await bootstrapMetaGovernanceStorage();
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  try { createTenant('client-co', 'A client of the operator'); } catch { /* reused runtime */ }
  const bo = await import('../../server/src/runtime/solomon-bot-orders.js');
  const bridge = await import('../../server/src/runtime/crm-tool-bridge.js');
  const contracts = await import('../../server/src/runtime/control-surface/contracts.js');
  const { registerAuthoritySpine } = await import('../../server/src/runtime/control-surface/authority/register.js');
  const { createTurnInterceptor } = await import('../../server/src/runtime/control-surface/integration/interceptor.js');
  const { registerMcpCrmBinding } = await import('../../server/src/runtime/crm-connector-mcp.js');
  const { __resetAttachedCrmsForTests } = await import('../../server/src/runtime/crm-attachments.js');
  const { __setRoninCrmForTests } = await import('../../server/src/runtime/ronin-crm-mcp.js');
  const { getLedgerForTenant, verifyTenantChain } = await import('../../server/src/storage/ledger.js');

  __setRoninCrmForTests(null); // no owner connection: the CRM below is attached by a binding, as any CRM can be
  __resetAttachedCrmsForTests();
  bo.__resetBotOrdersForTests();
  contracts.resetControlSurfaceForTests();
  const spine = registerAuthoritySpine({ startTimers: false });
  const events: Array<{ type: string; tenantId: string; data: any }> = [];
  const resolvedEvents: Array<{ data: any }> = [];
  spine.events.observeSources('primary', (e) => { if (e.type === 'bot_orders.asks') events.push(e as never); if (e.type === 'proposal.resolved') resolvedEvents.push(e as never); });

  const binding = (over: Record<string, unknown>) => ({
    crmId: 'acme-crm', label: 'Acme CRM', party: 'Acme', intake: 'pull', ownedByOperator: true, billing: 'free',
    entitlement: { stacks: ['lead-finder'], brain: 'solomon' }, resultSurface: { target: 'none', attachDevLinks: false, attachMarketPrice: false }, ...over,
  }) as never;
  registerMcpCrmBinding({ tenantId: 'primary', binding: binding({}), mcp: crmConnection as never });
  const clientSeen: string[] = [];
  registerMcpCrmBinding({
    tenantId: 'client-co', binding: binding({ crmId: 'client-crm', label: 'Client CRM', party: 'Client Co', ownedByOperator: false, billing: 'custom-one-off', entitlement: { stacks: ['lead-finder', 'custom-bots'], brain: 'solomon' } }),
    mcp: { async listTools() { clientSeen.push('tools/list'); return crmConnection.listTools(); }, async callTool(t: string, a: Record<string, any>) { clientSeen.push(t); return crmConnection.callTool(t, a); } } as never,
  });
  const env = {} as NodeJS.ProcessEnv;
  const logEntries = () => named('acme_order_ledger').map((c) => c.args);

  // ── BO-01 found by role ──
  const tools = TOOLS.map((t) => bridge.toCrmTool(t as never));
  const proto = bo.resolveBotOrderProtocol(tools);
  const noRole = bo.resolveBotOrderProtocol(tools.filter((t) => t.role !== 'floor.bot_report'));
  check('BO-01 report, order tools and order log are found by declared role under non-Ronin names; a role-less "station_bot_report" is never used',
    proto?.report === 'acme_bot_board' && [...(proto?.orders ?? [])].sort().join(',') === 'acme_belt_kick,acme_belt_switch,acme_gate_release'
      && proto?.orderLog === 'acme_order_ledger' && noRole === null,
    JSON.stringify({ report: proto?.report, orders: [...(proto?.orders ?? [])], orderLog: proto?.orderLog, noRole }));
  // The Ronin CRM's own listing (ronininc-crm#163): the same roles, its names; its report may be gated auto or read.
  const station = (reportGate: 'read' | 'auto' | 'confirm') => [
    role('station_bot_report', 'floor.bot_report', reportGate, {}),
    role('station_run_batch', 'floor.order', 'auto', { belt_id: { type: 'string' } }, ['belt_id']),
    role('station_belt_start', 'floor.order', 'confirm', { belt_id: { type: 'string' }, approval: { type: 'object' } }, ['belt_id']),
    role('station_belt_stop', 'floor.order', 'confirm', { belt_id: { type: 'string' }, approval: { type: 'object' } }, ['belt_id']),
    role('station_gate_approve', 'floor.order', 'confirm', { item_id: { type: 'string' }, approval: { type: 'object' }, gate_hash: { type: 'string' } }, ['item_id']),
    role('meeting_task_update', 'floor.settle', 'auto', { task_id: { type: 'string' }, status: { type: 'string' } }),
    role('station_order_log', 'floor.settle', 'auto', { order: { type: 'string' }, belt_id: { type: 'string' }, item_id: { type: 'string' }, outcome: { type: 'string' }, note: { type: 'string' }, receipt_id: { type: 'string' } }, ['order', 'belt_id', 'outcome', 'note']),
  ].map((t) => bridge.toCrmTool(t as never));
  const ronin = bo.resolveBotOrderProtocol(station('auto'));
  const read = async (gate: 'read' | 'auto' | 'confirm') => {
    const seen: string[] = [];
    const tick = await bo.runBotOrdersTick({ key: `station-${gate}`, label: 'Station CRM', tenantId: 'primary', adapterId: 'station', names: { label: 'Station CRM' },
      catalog: async () => station(gate), callTool: async (t: string) => { seen.push(t); return { generated_at: sec(T0), belts: [], checkin: null }; } } as never, { nowMs: T0, env: {} as never });
    return { ok: tick.ok, seen: seen.join(','), error: tick.error ?? '' };
  };
  const [rRead, rAuto, rConfirm] = [await read('read'), await read('auto'), await read('confirm')];
  bo.__resetBotOrdersForTests();
  check('BO-01b the Ronin CRM\'s station_* listing resolves by role (log by shape); its report is read gated read OR auto, never confirm',
    ronin?.report === 'station_bot_report' && ronin.orderLog === 'station_order_log' && [...ronin.orders].sort().join(',') === 'station_belt_start,station_belt_stop,station_gate_approve,station_run_batch'
      && rRead.ok && rRead.seen === 'station_bot_report' && rAuto.ok && rAuto.seen === 'station_bot_report' && !rConfirm.ok && rConfirm.seen === '' && /waits for a yes/.test(rConfirm.error),
    JSON.stringify({ ronin: ronin && { report: ronin.report, log: ronin.orderLog }, rRead, rAuto, rConfirm }));

  // ── BO-02 the pure planner ──
  const report = bo.parseBotReport({ belts: freshBelts() })!;
  const plan = bo.planBotOrders(report, { nowMs: T0, idleMs: 6 * H });
  const plan2 = bo.planBotOrders(report, { nowMs: T0, idleMs: 6 * H });
  const tuned = bo.planBotOrders(report, { nowMs: T0, idleMs: bo.botOrdersIdleMs({ SOLOMON_BOT_ORDERS_IDLE_HOURS: '12' } as never) });
  const approveAsk = plan.asks.find((a) => a.kind === 'approve_gate');
  const startAsks = plan.asks.filter((a) => a.kind === 'start');
  check('BO-02 ranking by money potential: money made first, then stock in play, then work waiting',
    plan.ranking.slice(0, 4).map((r) => r.belt_id).join(',') === 'content-studio,wholesale-re,store,newsletter', plan.ranking.map((r) => r.belt_id).join(','));
  check('BO-02 run_batch only for ON, supplied, idle belts offering it with no open batch (at_gate / moving) — never starved or paused',
    plan.runs.map((r) => r.belt_id).join(',') === 'dispatch,car-flipper,pricing' && !plan.runs.some((r) => ['lead-hunter', 'newsletter', 'content-studio', 'auto-blog', 'ebay', 'wholesale-re', 'store'].includes(r.belt_id)),
    plan.runs.map((r) => r.belt_id).join(','));
  check('BO-02 one consolidated approve ask; start asks biggest stock first; the lines say what to say',
    approveAsk?.line === "3 batches are waiting for your word: Content Studio, Newsletter, Auto Blog. Say 'approve them', or name one."
      && approveAsk.targets.map((t) => t.item_id).join(',') === 'c1,n1,b1'
      && startAsks.map((a) => a.line).join(' | ') === "Wholesale RE is off with 3,446 RE deals in play. Say 'start wholesale re' and I'll start it. | Store is off with 120 active products. Say 'start store' and I'll start it.",
    `${approveAsk?.line} | ${startAsks.map((a) => a.line).join(' | ')}`);
  check('BO-02 a starved belt is information, never an order; the planner never plans a stop; deterministic; idle window env-tunable',
    plan.info.includes('Lead Hunter is starved: Closed — no ZIP codes left to search.') && JSON.stringify(plan) === JSON.stringify(plan2)
      && !JSON.stringify(plan.runs.concat() as unknown[]).includes('"stop"') && plan.asks.every((a) => a.kind !== ('stop' as never))
      && !tuned.runs.some((r) => r.belt_id === 'dispatch') && tuned.runs.some((r) => r.belt_id === 'car-flipper') && bo.botOrdersIdleMs({} as never) === 6 * H,
    `${plan.info.join(' ')} | tuned: ${tuned.runs.map((r) => r.belt_id).join(',')}`);

  // ── BO-03 / BO-04 / BO-11 passes ──
  const p1 = await bo.runBotOrdersPass({ env, nowMs: T0 });
  const kicks1 = named('acme_belt_kick').map((c) => c.args.belt_id).sort().join(',');
  const asked1 = logEntries().filter((e) => e.outcome === 'asked').length;
  const events1 = events.length;
  const p2 = await bo.runBotOrdersPass({ env, nowMs: T0 + 3 * 60_000 });
  const kicks2 = named('acme_belt_kick').length;
  const asked2 = logEntries().filter((e) => e.outcome === 'asked').length;
  const p3 = await bo.runBotOrdersPass({ env, nowMs: T0 + 6 * H + 60_000 });
  const kicks3 = named('acme_belt_kick').slice(2).map((c) => c.args.belt_id).sort().join(',');
  check('BO-03 run_batch runs once per belt per window — not on the next tick, even though the CRM still shows the old last run',
    kicks1 === 'car-flipper,dispatch' && kicks2 === 2 && kicks3 === 'car-flipper,dispatch',
    `pass1 ${kicks1} | pass2 total ${kicks2} | pass3 ${kicks3}`);
  const flip = p1.ticks[0]!.ordered.find((o) => o.belt_id === 'car-flipper');
  const flipLog = logEntries().find((e) => e.order === 'run_batch' && e.belt_id === 'car-flipper');
  check('BO-03b a run_batch the CRM refuses (MCP isError {ok:false, note}) is "refused" with the CRM\'s note — not a transport failure — and not retried inside the window',
    flip?.outcome === 'refused' && /one per belt per hour/.test(flip.note) && flipLog?.outcome === 'refused' && /one per belt per hour/.test(String(flipLog.note))
      && p1.ticks[0]!.ordered.find((o) => o.belt_id === 'dispatch')?.outcome === 'done' && named('acme_belt_kick').filter((c) => c.args.belt_id === 'car-flipper').length === 2,
    `${JSON.stringify(flip)} | log ${JSON.stringify(flipLog)}`);
  check('BO-03 never a tool the CRM does not declare floor.order: the price tool the report points at is refused, never called',
    named('acme_set_prices').length === 0 && p1.ticks[0]!.ordered.some((o) => o.belt_id === 'pricing' && o.outcome === 'skipped' && /floor\.order/.test(o.note)),
    JSON.stringify(p1.ticks[0]!.ordered.find((o) => o.belt_id === 'pricing')));
  check('BO-04 word-asks are created, not executed: no start or release is called by a pass; each ask logged asked once',
    p1.board.asks.length === 3 && named('acme_belt_switch').length === 0 && named('acme_gate_release').length === 0
      && asked1 === 5 && asked2 === 5 && p2.ticks[0]!.ok && p3.ticks[0]!.ok,
    `asks ${p1.board.asks.map((a) => a.kind).join(',')} | asked logged ${asked1} then ${asked2}`);
  const firstEvent = events[0];
  check('BO-12 the asks reach the owner\'s tenant on the control bus with ONE spoken line; an unchanged pass is silent',
    events1 === 1 && firstEvent?.tenantId === 'primary' && firstEvent.data.asks.length === 3
      && firstEvent.data.announce?.line === "3 batches are waiting for your word: Content Studio, Newsletter, Auto Blog. Say 'approve them', or name one. 2 more asks are on the screen."
      && events.length === 1,
    `${events.length} event(s); line: ${firstEvent?.data.announce?.line}`);
  const annId = String(firstEvent?.data.announce?.id ?? '');
  const claim1 = bo.claimBotOrdersAnnouncement(annId);
  const claim2 = bo.claimBotOrdersAnnouncement(annId);
  // The board route: the owner's tenant sees the asks; any other tenant sees none.
  const { default: express } = await import('../../server/node_modules/express/index.js') as any;
  const { botOrdersRouter } = await import('../../server/src/routes/bot-orders.js');
  const app = express();
  app.use(express.json());
  app.use((req: any, res: any, next: any) => { res.locals.authSession = { sessionId: 's', sessionToken: 't', expiresAt: '2099-01-01T00:00:00.000Z', account: { id: 'acct-owner', role: 'ROOT', defaultTenantId: String(req.headers['x-test-tenant'] ?? 'primary') } }; next(); });
  app.use('/api/bot-orders', botOrdersRouter);
  const server = await new Promise<any>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/bot-orders`;
  const owner = await (await fetch(base)).json() as any;
  const other = await (await fetch(base, { headers: { 'x-test-tenant': 'client-co' } })).json() as any;
  server.close();
  check('BO-12 the line is claimed once (one window speaks it); the board shows the asks to the owner\'s tenant only',
    claim1 === firstEvent?.data.announce?.line && claim2 === null && owner?.data?.asks?.length === 3 && owner?.data?.announce === null
      && Array.isArray(other?.data?.asks) && other.data.asks.length === 0,
    `claim1 ${claim1 ? 'line' : 'null'} claim2 ${claim2} | owner ${owner?.data?.asks?.length} other ${other?.data?.asks?.length}`);

  // ── BO-07 who may not ──
  const intercept = createTurnInterceptor();
  const P = (kind: string, extra: Record<string, unknown> = {}) => ({ ...contracts.nonePrincipal('primary', 'acct-owner', 'desktop_nonce', true), kind, verifiedAt: new Date().toISOString(), ...extra }) as never;
  const operator = P('operator_typed');
  const turn = (utterance: string, principal: never, conversationId = 'conv-bo', mode: 'voice' | 'text' = 'text') =>
    intercept.intercept({ tenantId: 'primary', userId: 'acct-owner', conversationId, utterance, mode, principal, regexRoute: null });
  const before7 = calls.length;
  const unv = await turn('start store', P('unverified_voice', { reason: 'owner_mismatch' }), 'conv-u', 'voice');
  const local = await turn('start store', P('local_process', { reason: 'local_process' }), 'conv-l');
  const nobody = await turn('approve them', P('none', { reason: 'no_attestation' }), 'conv-n');
  const pendingAfterRefusals = spine.broker.pending('primary').length;

  // ── BO-05 operator_typed: start wholesale ──
  const proposed = await turn('start wholesale', operator, 'conv-op');
  const switchBefore = named('acme_belt_switch').length;
  // An unverified "yes, go ahead" against the pending order: NEEDS_OWNER, nothing runs.
  const unvYes = await turn('yes, go ahead', P('unverified_voice', { reason: 'owner_mismatch' }), 'conv-op', 'voice');
  const switchAfterUnv = named('acme_belt_switch').length;
  check('BO-07 an unverified voice, a local program and no principal never get a proposal; an unverified yes is NEEDS_OWNER',
    unv?.kind === 'owner_required' && local?.kind === 'owner_required' && nobody?.kind === 'owner_required' && pendingAfterRefusals === 0
      && calls.slice(before7).every((c) => c.tool !== 'acme_belt_switch' && c.tool !== 'acme_gate_release')
      && unvYes?.status === 'NEEDS_OWNER' && switchAfterUnv === 0,
    `${unv?.kind}/${local?.kind}/${nobody?.kind} pending ${pendingAfterRefusals} | unverified yes → ${unvYes?.status}`);
  const t5 = Date.now();
  const confirmed = await turn('yes, go ahead', operator, 'conv-op');
  const sw = named('acme_belt_switch')[0];
  const receipt = String(sw?.args.approval?.receipt_id ?? '');
  const receiptRow = getLedgerForTenant('primary', 500).find((r) => JSON.parse(r.requestPayload).receipt_id === receipt && JSON.parse(r.responsePayload).status === 'approved');
  const receiptReq = receiptRow ? JSON.parse(receiptRow.requestPayload) : null;
  const startLog = logEntries().find((e) => e.order === 'start' && e.outcome === 'done');
  check('BO-05 "start wholesale" (typed) → a YELLOW read-back proposal, origin bot-orders; nothing runs before the yes',
    proposed?.status === 'AWAITING_CONFIRMATION' && proposed.proposal?.origin === 'bot-orders' && proposed.proposal?.riskTier === 'YELLOW'
      && /^Start Wholesale RE in Acme CRM — 3,446 RE deals in play\. Say "yes, go ahead" to confirm, or "cancel"\.$/.test(proposed.spoken) && switchBefore === 0,
    `${proposed?.status} ${proposed?.proposal?.riskTier} | ${proposed?.spoken}`);
  check('BO-05 the yes runs start once with approval {operator_typed, the words, approved_at in seconds, receipt_id = <approval>:<belt>, on the ledger with its parent approval}',
    named('acme_belt_switch').length === 1 && sw!.args.belt_id === 'wholesale-re' && sw!.args.approval.principal === 'operator_typed'
      && sw!.args.approval.words === 'start wholesale' && Math.abs(sw!.args.approval.approved_at - t5 / 1000) < 10
      && /^apv_[0-9a-f]+:wholesale-re$/.test(receipt) && !!receiptRow && receiptReq?.words === 'start wholesale' && receiptReq?.principal === 'operator_typed'
      && receiptReq?.order === 'start' && receiptReq?.approvalId === receipt.split(':')[0],
    JSON.stringify(sw?.args));
  check('BO-05 done: logged with the receipt, verified from the CRM\'s own report, and said plainly',
    confirmed?.status === 'CONFIRMED' && confirmed.executed === true && confirmed.verified === true && confirmed.spoken === 'Started Wholesale RE in Acme CRM.'
      && startLog?.belt_id === 'wholesale-re' && startLog?.receipt_id === receipt && !bo.botOrdersBoard().asks.some((a) => /Wholesale/.test(a.line)),
    `${confirmed?.status} executed ${confirmed?.executed} verified ${confirmed?.verified} | ${confirmed?.spoken} | log ${JSON.stringify(startLog)}`);
  const direct = await bo.runConfirmedBotOrder(proposed!.proposal!, 'apv_test', P('unverified_voice', { reason: 'owner_mismatch' }));
  // Solomon-side single use: replaying the confirmed order with its (spent) approval orders nothing.
  const startApproval = String(resolvedEvents.find((e) => e.data?.proposalId === proposed?.proposal?.proposalId && e.data?.status === 'CONFIRMED')?.data?.approvalId ?? '');
  const switchesBeforeReplay = named('acme_belt_switch').length;
  const replay = await bo.runConfirmedBotOrder(proposed!.proposal!, startApproval, operator);
  check('BO-15 a replayed order is refused by Solomon: the broker approval is spent once, before any CRM call',
    startApproval.startsWith('apv_') && receipt.startsWith(`${startApproval}:`) && replay.status === 'REFUSED' && /approval_consumed/.test(replay.spoken)
      && named('acme_belt_switch').length === switchesBeforeReplay,
    `${replay.status}: ${replay.spoken}`);
  check('BO-07 the continuation itself refuses an unverified principal (defence in depth); nothing is called',
    direct.status === 'REFUSED' && named('acme_belt_switch').length === 1, `${direct.status}: ${direct.spoken}`);

  // ── BO-06 owner_voice: approve them, one went stale before the yes ──
  const voice = (n: number) => P('owner_voice', { reason: 'owner_match', decisionId: `dec_${String(n).padStart(32, '0')}`, utteranceId: `utt_${n}`, similarity: 0.9, speechMs: 1200 });
  const askApprove = await turn('approve them', voice(1), 'conv-ov', 'voice');
  belts.find((b) => b.id === 'newsletter')!.waiting_on_owner = []; // approved in the CRM before the owner's yes
  await new Promise((r) => setTimeout(r, 5));
  const yesVoice = await turn('yes, go ahead', voice(2), 'conv-ov', 'voice');
  const releases = named('acme_gate_release');
  const staleLog = logEntries().find((e) => e.order === 'approve_gate' && e.item_id === 'n1' && e.outcome === 'failed');
  check('BO-06 "approve them" (owner voice) → one proposal for the three waiting batches',
    askApprove?.status === 'AWAITING_CONFIRMATION' && askApprove.proposal?.origin === 'bot-orders'
      && /^Release 3 batches waiting at your review gate in Acme CRM: Content Studio, Newsletter, Auto Blog\. Say "yes, go ahead" to confirm, or "cancel"\.$/.test(askApprove.spoken),
    `${askApprove?.status} | ${askApprove?.spoken}`);
  check('BO-06 the yes releases the two still waiting, each with its own owner_voice receipt; the stale one is logged failed, never called',
    yesVoice?.status === 'CONFIRMED' && releases.length === 2 && releases.map((c) => c.args.item_id).sort().join(',') === 'b1,c1'
      && releases.every((c) => c.args.approval.principal === 'owner_voice' && c.args.approval.words === 'approve them')
      && new Set(releases.map((c) => c.args.approval.receipt_id)).size === 2
      && releases.every((c) => c.args.approval.receipt_id === `${String(releases[0]!.args.approval.receipt_id).split(':')[0]}:${c.args.item_id}`)
      && !!staleLog && /no longer waiting/.test(String(staleLog.note))
      && /Approved 2 batches \(Content Studio, Auto Blog\) in Acme CRM\. 1 didn't go through: Newsletter/.test(String(yesVoice.spoken)),
    `${yesVoice?.status} | ${yesVoice?.spoken} | ${releases.map((c) => c.args.item_id).join(',')}`);

  // ── BO-08 the CRM refuses ──
  belts.find((b) => b.id === 'content-studio')!.waiting_on_owner = [{ item_id: 'c9', title: 'Reel: dentists', stage: 'review', since: sec(T0) }];
  await bo.runBotOrdersPass({ env, nowMs: T0 + 7 * H }); // Store is still off: its ask is still open
  refuseNext = 'the belt is locked for maintenance';
  const p8 = await turn('start store', operator, 'conv-op8');
  const r8 = await turn('yes, go ahead', operator, 'conv-op8');
  const refusedLog = logEntries().find((e) => e.order === 'start' && e.belt_id === 'store' && e.outcome === 'refused');
  check('BO-08 a refusal the CRM states is logged refused (with its receipt), not done; the turn says so',
    p8?.status === 'AWAITING_CONFIRMATION' && r8?.executed === false && !!refusedLog && /locked for maintenance/.test(String(refusedLog.note)) && typeof refusedLog.receipt_id === 'string'
      && /Nothing went through: Store — the belt is locked for maintenance/.test(String(r8?.spoken)),
    `${r8?.status} ${r8?.spoken} | ${JSON.stringify(refusedLog)}`);

  alreadySpent = (r) => r.endsWith(':c9'); // as if this receipt had been spent before (the CRM's station_word_receipts)
  const p15 = await turn('approve content studio', operator, 'conv-op15');
  const r15 = await turn('yes, go ahead', operator, 'conv-op15');
  alreadySpent = () => false;
  const c9Calls = named('acme_gate_release').filter((c) => c.args.item_id === 'c9');
  const c9Log = logEntries().find((e) => e.order === 'approve_gate' && e.item_id === 'c9' && e.outcome !== 'asked');
  check('BO-15b the CRM refuses a receipt it already spent (isError {ok:false, note}): logged refused with its note and receipt, said plainly, not retried',
    p15?.status === 'AWAITING_CONFIRMATION' && /^Release the Content Studio batch "Reel: dentists" from your review gate in Acme CRM\./.test(p15.spoken)
      && c9Calls.length === 1 && c9Log?.outcome === 'refused' && /already used — each owner's word carries one order/.test(String(c9Log.note))
      && c9Log.receipt_id === c9Calls[0]!.args.approval.receipt_id && r15?.executed === false && /Nothing went through: Content Studio — Receipt .+:c9 was already used/.test(String(r15?.spoken)),
    `${r15?.status} | ${r15?.spoken} | ${JSON.stringify(c9Log)}`);

  // ── BO-06b five or more releases at once is a bulk action: RED, with the two-word challenge ──
  belts.find((b) => b.id === 'newsletter')!.waiting_on_owner = ['n2', 'n3', 'n4'].map((id) => ({ item_id: id, title: `Issue ${id}`, stage: 'review', since: sec(T0) }));
  belts.find((b) => b.id === 'auto-blog')!.waiting_on_owner = ['b2', 'b3'].map((id) => ({ item_id: id, title: `Post ${id}`, stage: 'review', since: sec(T0) }));
  await bo.runBotOrdersPass({ env, nowMs: T0 + 8 * H });
  const bulk = await turn('approve them', operator, 'conv-bulk');
  const releasesBefore = named('acme_gate_release').length;
  const cancelled = await turn('cancel', operator, 'conv-bulk');
  check('BO-06b five or more releases at once is RED with a two-word challenge; "cancel" runs nothing',
    bulk?.status === 'AWAITING_CONFIRMATION' && bulk.proposal?.riskTier === 'RED' && typeof bulk.proposal?.challenge === 'string'
      && cancelled?.status === 'CANCELLED' && named('acme_gate_release').length === releasesBefore,
    `${bulk?.proposal?.riskTier} challenge ${bulk?.proposal?.challenge ? 'set' : 'none'} | ${cancelled?.status}`);

  // ── BO-09 the order log ──
  const outcomes = new Set(logEntries().map((e) => `${e.order}:${e.outcome}`));
  check('BO-09 the CRM order log holds every order and outcome, done ones with their receipts',
    ['run_batch:done', 'run_batch:refused', 'approve_gate:asked', 'start:asked', 'start:done', 'approve_gate:done', 'approve_gate:failed', 'start:refused'].every((k) => outcomes.has(k))
      && logEntries().filter((e) => e.outcome === 'done').every((e) => typeof e.receipt_id === 'string' && e.receipt_id.length > 0)
      && named('acme_job_progress').length === 0,
    [...outcomes].join(' '));

  // ── BO-10 the ledger ──
  const rows = getLedgerForTenant('primary', 1000).map((r) => ({ req: JSON.parse(r.requestPayload), res: JSON.parse(r.responsePayload) })).filter((r) => r.req.kind === 'bot_order');
  const statuses = new Set(rows.map((r) => `${r.req.order}:${r.res.status}`));
  const chain = verifyTenantChain('primary') as { valid?: boolean; ok?: boolean };
  check('BO-10 the hash-chained ledger holds ordered / done / asked / approved / refused rows and the chain verifies',
    ['run_batch:ordered', 'run_batch:done', 'run_batch:refused', 'approve_gate:asked', 'approve_gate:refused', 'start:asked', 'start:approved', 'start:done', 'approve_gate:approved', 'approve_gate:done', 'start:refused'].every((k) => statuses.has(k))
      && (chain.valid === true || chain.ok === true),
    `${[...statuses].join(' ')} | chain ${JSON.stringify(chain).slice(0, 80)}`);

  // ── BO-11 client CRM ──
  check('BO-11 a client\'s CRM is never read or ordered (default-deny), and the pass says why',
    clientSeen.length === 0 && p1.skipped.some((s) => /Client CRM: a client's CRM/.test(s)), `${clientSeen.join(',') || 'untouched'} | ${p1.skipped.join('; ')}`);

  // ── BO-13 off switch ──
  const callsBefore = calls.length;
  const eventsBefore = events.length;
  const offPass = await bo.runBotOrdersPass({ env: { SOLOMON_BOT_ORDERS: 'off' } as never, nowMs: T0 + 30 * H });
  const offEvent = events.slice(eventsBefore).find((e) => e.data.enabled === false);
  process.env.SOLOMON_BOT_ORDERS = 'off';
  const offTurn = await turn('start store', operator, 'conv-off');
  delete process.env.SOLOMON_BOT_ORDERS;
  const floorOff = await bo.runBotOrdersPass({ env: { SOLOMON_FLOOR_LOOP: 'off' } as never, nowMs: T0 + 31 * H });
  check('BO-13 SOLOMON_BOT_ORDERS=off (and SOLOMON_FLOOR_LOOP=off) reads nothing, orders nothing, clears the asks; the words fall through',
    offPass.off === 'SOLOMON_BOT_ORDERS=off' && floorOff.off === 'SOLOMON_FLOOR_LOOP=off' && calls.length === callsBefore
      && offPass.board.asks.length === 0 && !!offEvent && offTurn === null && spine.broker.pending('primary').length === 0,
    `${offPass.off} / ${floorOff.off} | calls +${calls.length - callsBefore} | turn ${offTurn === null ? 'unclaimed' : JSON.stringify(offTurn).slice(0, 80)}`);

  // ── BO-14 source ──
  const src = readFileSync(join(ROOT, 'server/src/runtime/solomon-bot-orders.ts'), 'utf8');
  const namedTools = TOOLS.map((t) => t.name).filter((n) => new RegExp(`\\b${n}\\b`).test(src));
  const interceptorSrc = readFileSync(join(ROOT, 'server/src/runtime/control-surface/integration/interceptor.ts'), 'utf8');
  const cueInInterceptor = /const BOT_ORDER_WORD_CUE = (\/.+\/i);/.exec(interceptorSrc)?.[1];
  const dispatchSrc = readFileSync(join(ROOT, 'server/src/runtime/route-dispatch.ts'), 'utf8');
  check('BO-14 the lane names no CRM tool; the interceptor pre-check is the lane\'s; the voice bridge never picks a floor.order tool',
    namedTools.length === 0 && cueInInterceptor === String(bo.BOT_ORDER_WORD_CUE) && /tools = tools\.filter\(\(t\) => t\.role !== 'floor\.order'\);\n\s*const chosen = await chooseCrmTool/.test(dispatchSrc)
      && bo.parseBotOrderWords('Solomon, start wholesale please')?.kind === 'start' && bo.parseBotOrderWords('approve them')?.kind === 'approve_all'
      && bo.parseBotOrderWords('approve the newsletter batch')?.kind === 'approve_one' && bo.parseBotOrderWords('what time is it') === null,
    `named: ${namedTools.join(',') || 'none'} | cue ${cueInInterceptor === String(bo.BOT_ORDER_WORD_CUE) ? 'same' : 'differs'}`);

  spine.stop();
  __resetAttachedCrmsForTests();
  __setRoninCrmForTests(undefined);
  harness.finish();
  console.log('BOT_ORDERS_PASS');
}
main().catch((e) => { console.error(e); process.exit(1); });
