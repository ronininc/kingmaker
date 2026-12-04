// SOLOMON'S FLOOR LOOP — the floor's bots carry work TO Solomon, and he carries the results back.
//
// Operator, 2026-10-05: "I don't have the floor bots running my tasks to and from Solomon." The CRM queues work for him —
// tasks an owner approved in a meeting at the orb, rep requests routed to him while he was online — and serves all of it
// in one read, each item naming the tool that settles it (report_with). Nothing on this side ever polled it, so the work
// sat there. This loop does, every few minutes while the CRM is connected, through the CRM bridge:
//   • a MEETING TASK — the owner approved it, so it is the owner's instruction. The bridge picks the CRM tool; a read or
//     a change the CRM gates 'auto' runs (with a ledger receipt naming the approving owner) and the task is reported
//     done with what came back. A 'confirm' tool — a send, a publish, money — is NOT run: the task is reported GATED,
//     which pings the owner. No fitting tool → gated, "needs a person", with the reason.
//   • a REP REQUEST — a rep's question, not the owner's: READS ONLY. A read that answers it is posted back through the
//     item's own report tool (an internal note; nothing is sent to anyone). Anything else stays for the operator.
//   • a REPAIR TICKET is code work for the coder on the Mac: counted here, never claimed.
//
// Operator, 2026-10-06: "Solomon is supposed to go into CRMs agnostically — don't hardcode it." The floor is found by the
// ROLE a CRM declares on each tool (tools/list `_meta['solomon/role']`), never by name: floor.work_queue on the queue,
// floor.settle on every tool an item may report through, floor.bookkeeping on its other floor tools. A report goes only
// through the item's own report_with tool, with its args plus the outcome (a meeting task: status, progress, note,
// result; a rep request: answer), and only when that tool declares floor.settle and is not gated 'confirm' — the queue is
// data, so it can never steer a "report" into a send. No floor.* tool is ever the bridge's pick to settle a task.
// Every CRM's floor, not one CRM's: the owner's connected CRM ("connect my CRM"), and every CRM a binding attached
// (crm-attachments.ts) that is the operator's own. A client's CRM is default-deny — its floor is its owner's business,
// and no stack sells floor work yet. One CRM reached two ways (the same server URL) is worked once. Names in id slots
// are looked up only through the owner's connection; in any other CRM a name is asked, never guessed.
// Each item is tried once per RETRY window, at most MAX_PER_TICK per CRM per pass. Off with SOLOMON_FLOOR_LOOP=off.
// The same tick then runs the bot orders (solomon-bot-orders.ts) over the same CRMs; SOLOMON_BOT_ORDERS=off stops only those.

import { resolveRoninCrm, roninCrmOwnerTenant, ownerCrmServerUrl, toolData, type RoninCrm } from './ronin-crm-mcp.js';
import { chooseCrmTool, crmToolCatalog, crmToolsFromListing, crmGateFor, resolveNamedArgs, missingRequired, formatCrmResult, withOperatorApproval, type CrmTool } from './crm-tool-bridge.js';
import { attachedCrms, crmEndpointKey, crmWebOrigin, type AttachedCrm } from './crm-attachments.js';
import type { CrmBinding } from './crm-connector.js';
import { executeGeneralProposal, recordGeneralProposalCommitted } from './general-proposal-executor.js';
import { logger } from '../utils/logging.js';

export interface FloorItem {
  kind: 'meeting_task' | 'rep_request' | 'repair_ticket';
  id: string;
  title: string;
  detail: string;
  context: Record<string, unknown>;
  report_with: { tool: string; args: Record<string, unknown> };
}
export type FloorOutcome = 'done' | 'gated' | 'failed' | 'answered' | 'left' | 'counted';
export interface FloorTickResult { ok: boolean; polled: number; handled: Array<{ id: string; kind: string; outcome: FloorOutcome; note: string }>; error?: string }

export const FLOOR_INTERVAL_MS = 3 * 60_000;
const RETRY_MS = 6 * 60 * 60_000;
const MAX_PER_TICK = 5;

/** The roles a CRM declares on its floor tools (tools/list `_meta['solomon/role']`) so Solomon works its floor whatever they are named. */
export const FLOOR_ROLES = { workQueue: 'floor.work_queue', settle: 'floor.settle', bookkeeping: 'floor.bookkeeping' } as const;
const isFloorRole = (role: string | null): boolean => !!role && role.startsWith('floor.');

// LEGACY FALLBACK — the Ronin CRM's floor tools by name, for a deployed Ronin CRM that predates the floor roles
// (ronininc-crm branch claude/floor-roles declares them). Used ONLY when a CRM declares no floor.* role at all.
// REMOVE this block, and the legacy branch of resolveFloorProtocol, once the deployed Ronin CRM lists the roles.
const LEGACY_RONIN_FLOOR = Object.freeze({
  workQueue: 'solomon_work_queue',
  settle: ['meeting_task_update', 'station_answer_request', 'station_repair_claim'],
  bookkeeping: ['meeting_tasks', 'meeting_inbox', 'meeting_propose', 'office_ticket', 'station_inbox', 'station_repair_tickets', 'station_repair_pr'],
});

/** One CRM's floor: the queue to poll, the tools an item may report through, and every floor tool (never a pick to settle a task). */
export interface FloorProtocol { queue: string; settle: ReadonlySet<string>; floorTools: ReadonlySet<string>; legacy: boolean }

/** The CRM's floor by declared role (the legacy names only when it declares none); null when it offers no queue. */
export function resolveFloorProtocol(tools: CrmTool[]): FloorProtocol | null {
  const declared = tools.filter((t) => isFloorRole(t.role));
  if (declared.length) {
    const queue = declared.find((t) => t.role === FLOOR_ROLES.workQueue);
    if (!queue) return null;
    const settle = new Set(declared.filter((t) => t.role === FLOOR_ROLES.settle).map((t) => t.name));
    return { queue: queue.name, settle, floorTools: new Set(declared.map((t) => t.name)), legacy: false };
  }
  if (!tools.some((t) => t.name === LEGACY_RONIN_FLOOR.workQueue)) return null;
  const all = [LEGACY_RONIN_FLOOR.workQueue, ...LEGACY_RONIN_FLOOR.settle, ...LEGACY_RONIN_FLOOR.bookkeeping];
  return { queue: LEGACY_RONIN_FLOOR.workQueue, settle: new Set(LEGACY_RONIN_FLOOR.settle), floorTools: new Set(all), legacy: true };
}

// ── Which CRMs ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** One CRM whose floor Solomon works, however it is connected. */
export interface FloorCrm {
  /** Unique per CRM: retries are kept per CRM, so two CRMs' item ids never collide. */
  key: string;
  label: string;
  /** Whose ledger its receipts land in. */
  tenantId: string;
  /** The ledger's adapter id for its changes. */
  adapterId: string;
  catalog(now: number): Promise<CrmTool[]>;
  callTool<T = unknown>(tool: string, args: Record<string, unknown>): Promise<T>;
  /** What names are looked up in: the owner's connection can; any other CRM is asked (resolveNamedArgs). */
  names: RoninCrm | { label: string };
  /** Its web app's origin (from its MCP server URL), for a link opened on the owner's screen; null when unknown. */
  webOrigin?: string | null;
}

/** The owner's connected CRM. Its catalog and ledger id are the ones the voice bridge uses. */
export function ownerFloorCrm(ronin: RoninCrm, tenantId: string, webOrigin: string | null = null): FloorCrm {
  return { key: 'owner', label: ronin.label, tenantId, adapterId: 'ronin-crm', catalog: (now) => crmToolCatalog(ronin, now), callTool: (t, a) => ronin.callTool(t, a), names: ronin, webOrigin };
}

const CATALOG_TTL_MS = 5 * 60_000;
const attachedCatalogs = new WeakMap<AttachedCrm, { at: number; tools: CrmTool[] }>();
/** A CRM a binding attached; its tools are listed per attachment, so re-attaching reads them fresh. */
export function attachedFloorCrm(crm: AttachedCrm): FloorCrm {
  const { tenantId, binding, connection } = crm;
  return {
    key: `${tenantId}::${binding.crmId}`, label: binding.label, tenantId, adapterId: binding.crmId, names: { label: binding.label }, webOrigin: crmWebOrigin(crm.endpoint),
    async catalog(now) {
      const cached = attachedCatalogs.get(crm);
      if (cached && now - cached.at < CATALOG_TTL_MS) return cached.tools;
      if (!connection.listTools) throw new Error(`${binding.label} does not list its tools, so its floor can't be found.`);
      const listed = await connection.listTools();
      if (!listed.ok) throw new Error(`${binding.label} tools/list failed: ${listed.error ?? 'unknown error'}`);
      const tools = crmToolsFromListing(listed.tools);
      attachedCatalogs.set(crm, { at: now, tools });
      return tools;
    },
    callTool: async <T>(tool: string, args: Record<string, unknown>) => toolData(await connection.callTool(tool, args), tool, binding.label) as T,
  };
}

/** The operator's own CRMs only; a client's CRM is default-deny (no stack sells floor work yet). */
export function bindingAllowsFloor(binding: CrmBinding): boolean { return binding.ownedByOperator; }

/** Every CRM whose floor is worked this pass (the owner's first), with why each other attached CRM was left out. */
export function floorCrms(env: NodeJS.ProcessEnv = process.env): { crms: FloorCrm[]; skipped: string[] } {
  const crms: FloorCrm[] = [];
  const skipped: string[] = [];
  const servers = new Set<string>();
  const ownerTenant = roninCrmOwnerTenant(env);
  const ronin = resolveRoninCrm(ownerTenant, env);
  if (ronin) {
    crms.push(ownerFloorCrm(ronin, ownerTenant, crmWebOrigin(ownerCrmServerUrl(env))));
    const server = crmEndpointKey(ownerCrmServerUrl(env));
    if (server) servers.add(server);
  }
  for (const crm of attachedCrms()) {
    if (!bindingAllowsFloor(crm.binding)) { skipped.push(`${crm.binding.label}: a client's CRM, not the operator's`); continue; }
    // The floor's queue claims nothing, so one CRM polled through two connections would run each task twice.
    const server = crmEndpointKey(crm.endpoint);
    if (server && servers.has(server)) { skipped.push(`${crm.binding.label}: already worked through another connection to ${server}`); continue; }
    if (server) servers.add(server);
    crms.push(attachedFloorCrm(crm));
  }
  return { crms, skipped };
}

const attempted = new Map<string, number>();
const warnedLegacy = new Set<string>();
let lastWorked: string | null = null;
export function __resetFloorLoopForTests(): void { attempted.clear(); warnedLegacy.clear(); lastWorked = null; }

const clip = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Why an item can't be reported through its own report_with tool with these args, or null when it can. */
function settleRefusal(item: FloorItem, floor: FloorProtocol, tools: CrmTool[], args: Record<string, unknown>): string | null {
  const name = String(item.report_with?.tool ?? '');
  const tool = tools.find((t) => t.name === name);
  if (!tool || !floor.settle.has(name)) return `its report tool "${clip(name, 60)}" is not one this CRM declares ${FLOOR_ROLES.settle}`;
  if (crmGateFor(tool, args) === 'confirm') return `reporting through ${name} waits for a yes`;
  return null;
}
async function settle(crm: FloorCrm, item: FloorItem, floor: FloorProtocol, tools: CrmTool[], outcome: Record<string, unknown>): Promise<unknown> {
  const args = { ...(item.report_with?.args ?? {}), ...outcome };
  const refused = settleRefusal(item, floor, tools, args);
  if (refused) throw new Error(`Can't report: ${refused}.`);
  return crm.callTool(item.report_with.tool, args);
}

async function runMeetingTask(crm: FloorCrm, item: FloorItem, floor: FloorProtocol, tools: CrmTool[], choose: typeof chooseCrmTool): Promise<{ outcome: FloorOutcome; note: string }> {
  const { tenantId, adapterId } = crm;
  const report = (status: 'running' | 'done' | 'failed' | 'gated', extra: { note?: string; result?: string; progress?: number }) =>
    settle(crm, item, floor, tools, { status, ...(extra.note ? { note: clip(extra.note, 280) } : {}), ...(extra.result ? { result: extra.result.slice(0, 4000) } : {}), ...(extra.progress !== undefined ? { progress: extra.progress } : {}) });
  const gated = async (note: string) => { await report('gated', { note }); return { outcome: 'gated' as const, note }; };
  await report('running', { progress: 0.1, note: 'Solomon picked this up.' });

  const usable = tools.filter((t) => !floor.floorTools.has(t.name));
  const chosen = await choose(clip(`${item.title}. ${item.detail}`, 1200), usable);
  if (!chosen.ok) return gated(`Needs a person: ${chosen.reason}.`);
  const { tool, say } = chosen.choice;
  const resolved = await resolveNamedArgs(crm.names, tool, chosen.choice.args).catch((e) => ({ ok: false as const, question: errText(e) }));
  if (!resolved.ok) return gated(`Needs a person: ${resolved.question}`);
  const missing = missingRequired(tool, withOperatorApproval(tool, resolved.args));
  if (missing.length) return gated(`Needs a person: ${say} needs the ${missing.join(', ').replace(/_/g, ' ')}.`);
  const gate = crmGateFor(tool, resolved.args);
  if (gate === 'confirm') return gated(`Waits for your yes: ${say}.`);

  const approver = String(item.context.approved_by ?? '') || 'meeting-owner';
  const request = `Floor task "${clip(item.title, 120)}" → ${tool.name}: ${say}`;
  // A change is a governed write like any other: proposed through the general gate, a ledger receipt either way.
  if (gate === 'auto') {
    const proposal = executeGeneralProposal({ category: 'crm', provider: adapterId, action: tool.name, args: { fullName: clip(item.title, 120) }, requestedBy: 'solomon-floor-loop', tenantId, userId: 'solomon-floor-loop' });
    if (proposal.status !== 'PROPOSED') return gated(`Refused by the governance gate (${proposal.code}): ${proposal.reason}`);
  }
  try {
    const data = await crm.callTool(tool.name, gate === 'auto' ? withOperatorApproval(tool, resolved.args) : resolved.args);
    const result = formatCrmResult(tool, data, 1500);
    if (gate === 'auto') recordGeneralProposalCommitted({ tenantId, kind: 'connector-apply', adapterId, naturalLanguageRequest: request, approvedBy: `meeting-approval:${approver}`, result: 'EXECUTED_OK', reason: 'Owner-approved meeting task, run by the floor loop.' });
    await report('done', { note: say, result });
    return { outcome: 'done', note: say };
  } catch (error) {
    if (gate === 'auto') recordGeneralProposalCommitted({ tenantId, kind: 'connector-apply', adapterId, naturalLanguageRequest: request, approvedBy: `meeting-approval:${approver}`, result: 'EXECUTED_FAILED', reason: errText(error) });
    const note = `${say} failed: ${errText(error)}`;
    await report('failed', { note });
    return { outcome: 'failed', note };
  }
}

async function answerRepRequest(crm: FloorCrm, item: FloorItem, floor: FloorProtocol, tools: CrmTool[], choose: typeof chooseCrmTool): Promise<{ outcome: FloorOutcome; note: string }> {
  // A rep's question can only be answered from READS — a rep never drives a change through Solomon.
  const reads = tools.filter((t) => t.gate === 'read' && !floor.floorTools.has(t.name));
  const chosen = await choose(clip(`${item.title}. ${item.detail}`, 1200), reads);
  if (!chosen.ok) return { outcome: 'left', note: `Left for the operator: ${chosen.reason}.` };
  const resolved = await resolveNamedArgs(crm.names, chosen.choice.tool, chosen.choice.args).catch((e) => ({ ok: false as const, question: errText(e) }));
  if (!resolved.ok || missingRequired(chosen.choice.tool, resolved.args).length || crmGateFor(chosen.choice.tool, resolved.args) !== 'read') {
    return { outcome: 'left', note: 'Left for the operator: the answer needs more than a lookup.' };
  }
  const data = await crm.callTool(chosen.choice.tool.name, resolved.args);
  const answer = `${formatCrmResult(chosen.choice.tool, data, 3500)}\n\n(Looked up by Solomon from the CRM: ${chosen.choice.tool.name}.)`;
  await settle(crm, item, floor, tools, { answer });
  return { outcome: 'answered', note: chosen.choice.say };
}

/** One pass over one CRM's floor queue. Never throws: a failure is reported in the result and the next pass retries. */
export async function runFloorTick(crm: FloorCrm, opts: { choose?: typeof chooseCrmTool; now?: number } = {}): Promise<FloorTickResult> {
  const now = opts.now ?? Date.now();
  const choose = opts.choose ?? chooseCrmTool;
  let items: FloorItem[];
  let tools: CrmTool[];
  let floor: FloorProtocol | null;
  try {
    tools = await crm.catalog(now);
    floor = resolveFloorProtocol(tools);
    if (!floor) return { ok: false, polled: 0, handled: [], error: `${crm.label} declares no ${FLOOR_ROLES.workQueue} tool, so it has no floor queue for Solomon.` };
    if (floor.legacy && !warnedLegacy.has(crm.key)) {
      warnedLegacy.add(crm.key);
      logger.warn('solomon-floor-loop', `${crm.label} declares no floor roles; working its floor by the legacy Ronin tool names until it does.`);
    }
    const queue = await crm.callTool<{ items?: FloorItem[] }>(floor.queue, { limit: 25 });
    items = Array.isArray(queue?.items) ? queue.items : [];
  } catch (error) {
    return { ok: false, polled: 0, handled: [], error: errText(error) };
  }
  const handled: FloorTickResult['handled'] = [];
  for (const item of items) {
    if (handled.filter((h) => h.outcome !== 'counted').length >= MAX_PER_TICK) break;
    if (item.kind === 'repair_ticket') { handled.push({ id: item.id, kind: item.kind, outcome: 'counted', note: 'Code work for the coder on the Mac.' }); continue; }
    const seen = `${crm.key}::${item.id}`;
    const last = attempted.get(seen);
    if (last !== undefined && now - last < RETRY_MS) continue;
    attempted.set(seen, now);
    // An item that can't be reported back is never run: its work would happen with no word of it reaching the floor.
    const refused = settleRefusal(item, floor, tools, item.report_with?.args ?? {});
    if (refused) { handled.push({ id: item.id, kind: item.kind, outcome: 'failed', note: `Not run: ${refused}.` }); continue; }
    try {
      const r = item.kind === 'meeting_task' ? await runMeetingTask(crm, item, floor, tools, choose) : await answerRepRequest(crm, item, floor, tools, choose);
      handled.push({ id: item.id, kind: item.kind, ...r });
    } catch (error) {
      handled.push({ id: item.id, kind: item.kind, outcome: 'failed', note: errText(error) });
    }
  }
  const acted = handled.filter((h) => h.outcome !== 'counted');
  if (acted.length) logger.audit('solomon-floor-loop', 'Floor pass', { crm: crm.label, polled: items.length, handled: acted.map((h) => ({ id: h.id, kind: h.kind, outcome: h.outcome })) });
  return { ok: true, polled: items.length, handled };
}

/** One pass over every worked CRM's floor, one CRM after another. Never throws. */
export async function runFloorPass(opts: { env?: NodeJS.ProcessEnv; choose?: typeof chooseCrmTool; now?: number } = {}): Promise<{ ticks: Array<{ crm: string } & FloorTickResult>; skipped: string[] }> {
  const { crms, skipped } = floorCrms(opts.env ?? process.env);
  const ticks: Array<{ crm: string } & FloorTickResult> = [];
  for (const crm of crms) ticks.push({ crm: crm.label, ...(await runFloorTick(crm, opts)) });
  const worked = crms.length ? `Working the floor of ${crms.map((c) => c.label).join(', ')}` : 'No CRM floor to work: connect a CRM ("connect my CRM", or attach a binding)';
  const summary = skipped.length ? `${worked}. Left out: ${skipped.join('; ')}.` : `${worked}.`;
  if (summary !== lastWorked) { logger.info('solomon-floor-loop', summary); lastWorked = summary; }
  return { ticks, skipped };
}

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;
/** Start the loop (idempotent). It works only the CRMs connected at each pass; a pass never overlaps the last one. */
export function startSolomonFloorLoop(env: NodeJS.ProcessEnv = process.env): boolean {
  if (timer || String(env.SOLOMON_FLOOR_LOOP ?? '').trim().toLowerCase() === 'off' || env.NODE_ENV === 'test') return false;
  const pass = async () => {
    if (running) return;
    running = true;
    try {
      await runFloorPass({ env });
      // Same tick, same CRMs: read what each CRM's bots are doing and give them their orders (solomon-bot-orders.ts).
      if (String(env.SOLOMON_BOT_ORDERS ?? '').trim().toLowerCase() !== 'off') {
        await import('./solomon-bot-orders.js').then((m) => m.runBotOrdersPass({ env })).catch((error) => {
          logger.warn('solomon-floor-loop', 'Bot orders pass failed; the next tick retries', { error: errText(error) });
        });
      }
    } finally { running = false; }
  };
  timer = setInterval(() => { void pass(); }, FLOOR_INTERVAL_MS);
  timer.unref?.();
  setTimeout(() => { void pass(); }, 30_000).unref?.();
  return true;
}
export function stopSolomonFloorLoop(): void { if (timer) clearInterval(timer); timer = null; }
