// CRM BOT LOOP — every attached CRM's bots, whichever CRM it is.
//
// Operator, 2026-10-06: "solomon is supposed to go into crms agnostically." No CRM is named here. A CRM reaches this loop
// one of two ways, and from then on it is just a BotCrmPort (crm-bot-protocol.ts):
//   • a spine binding — registerMcpCrmBinding (crm-connector-mcp.ts) registers every CRM attached over MCP; its binding
//     decides whether its bots may run here (bindingAllowsBots: the operator's own CRMs always, a client's only with the
//     'custom-bots' stack it bought) and may name its bot tools (botTools overrides);
//   • the owner's vault-connected CRM — the connection the owner sealed with "connect my CRM", which the floor loop and
//     the CRM bridge already use; it is operator-owned by definition.
// Either way the bot protocol is DISCOVERED from the CRM's own tools/list (resolveBotProtocol): a CRM that offers none is
// skipped quietly, and the idle reason is logged once when it changes — never a silent "offline".

import { resolveBotProtocol, type BotCrmPort, type BotRole } from './crm-bot-protocol.js';
import type { CrmBinding } from './crm-connector.js';
import type { McpToolCallResult, McpToolListResult } from './generic-mcp-connector.js';
import { resolveRoninCrm, roninCrmOwnerTenant } from './ronin-crm-mcp.js';
import { logger } from '../utils/logging.js';

export const BOT_LOOP_INTERVAL_MS = 60_000;
const TOOL_LIST_TTL_MS = 10 * 60_000;

/** A raw MCP connection (GenericMcpConnector, or a test fake). */
export interface BotCrmConnection {
  callTool(toolName: string, toolArguments?: Record<string, unknown>): Promise<McpToolCallResult>;
  listTools?(): Promise<McpToolListResult>;
}

/** The operator's own CRMs always; a client's CRM only when it bought the 'custom-bots' stack (default-deny). */
export function bindingAllowsBots(binding: CrmBinding): boolean {
  return binding.ownedByOperator || binding.entitlement.stacks.includes('custom-bots');
}

/** A connection with its tools listed and its calls returning data — what a port is built from. */
interface ToolSurface {
  crmId: string;
  label: string;
  ownedByOperator: boolean;
  overrides: Partial<Record<BotRole, string>>;
  list(): Promise<Array<{ name: string; _meta?: Record<string, unknown> | null }>>;
  call<T>(tool: string, args: Record<string, unknown>): Promise<T>;
}

/** A tool result's data (structuredContent, else the first text parsed as JSON); a failed call throws readably. */
function resultData(call: McpToolCallResult, tool: string, label: string): unknown {
  const r = call.result as { structuredContent?: unknown; content?: Array<{ type?: string; text?: string }> } | undefined;
  const text = r?.content?.find((c) => c?.type === 'text' && typeof c.text === 'string')?.text;
  if (!call.ok || call.isError) throw new Error(`${label} ${tool} failed: ${call.error ?? text ?? 'the tool reported an error'}`);
  if (r && r.structuredContent !== undefined) return r.structuredContent;
  if (typeof text === 'string') { try { return JSON.parse(text); } catch { return text; } }
  return r ?? null;
}

function surfaceFromConnection(binding: CrmBinding, connection: BotCrmConnection, overrides: Partial<Record<BotRole, string>>): ToolSurface {
  return {
    crmId: binding.crmId,
    label: binding.label,
    ownedByOperator: binding.ownedByOperator,
    overrides,
    async list() {
      // A connection that cannot list its tools offers only what its binding named explicitly.
      if (!connection.listTools) return Object.values(overrides).filter((n): n is string => Boolean(n)).map((name) => ({ name }));
      const listed = await connection.listTools();
      if (!listed.ok) throw new Error(`${binding.label} tools/list failed: ${listed.error ?? 'unknown error'}`);
      return listed.tools;
    },
    async call<T>(tool: string, args: Record<string, unknown>) { return resultData(await connection.callTool(tool, args), tool, binding.label) as T; },
  };
}

// ── registry ────────────────────────────────────────────────────────────────────────────────────────────────────────
const registered = new Map<string, ToolSurface>();

/** Called by every CRM binding as it attaches. Returns false (and registers nothing) when the binding does not allow bots. */
export function registerBotCrm(input: { tenantId: string; binding: CrmBinding; connection: BotCrmConnection; overrides?: Partial<Record<BotRole, string>> }): boolean {
  const key = `${input.tenantId}::${input.binding.crmId}`;
  if (!bindingAllowsBots(input.binding)) { registered.delete(key); return false; }
  registered.set(key, surfaceFromConnection(input.binding, input.connection, input.overrides ?? {}));
  return true;
}
export function __resetBotCrmsForTests(): void { registered.clear(); toolCache.clear(); lastIdleReason = null; }

/** The owner's vault-connected CRM, as a surface (null when none is connected). */
function ownerSurface(env: NodeJS.ProcessEnv): ToolSurface | null {
  const crm = resolveRoninCrm(roninCrmOwnerTenant(env), env);
  if (!crm) return null;
  return {
    crmId: 'owner-crm',
    label: crm.label,
    ownedByOperator: true,
    overrides: {},
    async list() { return crm.tools(); },
    call: <T>(tool: string, args: Record<string, unknown>) => crm.callTool<T>(tool, args),
  };
}

const toolCache = new Map<string, { at: number; tools: Array<{ name: string; _meta?: Record<string, unknown> | null }> }>();

/** Every attached CRM that offers the bot protocol right now, with why each other one was skipped. */
export async function botCrmPorts(opts: { env?: NodeJS.ProcessEnv; now?: number; includeOwner?: boolean } = {}): Promise<{ ports: BotCrmPort[]; skipped: string[] }> {
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now();
  const surfaces = [...registered.values()];
  const owner = opts.includeOwner === false ? null : ownerSurface(env);
  if (owner) surfaces.push(owner);
  const ports: BotCrmPort[] = [];
  const skipped: string[] = [];
  for (const surface of surfaces) {
    let tools = toolCache.get(surface.crmId);
    if (!tools || now - tools.at > TOOL_LIST_TTL_MS) {
      try { tools = { at: now, tools: await surface.list() }; toolCache.set(surface.crmId, tools); }
      catch (error) { skipped.push(`${surface.label}: ${error instanceof Error ? error.message : String(error)}`); continue; }
    }
    const protocol = resolveBotProtocol(tools.tools, surface.overrides);
    if (!protocol) { skipped.push(`${surface.label}: offers no bot protocol`); continue; }
    ports.push({ crmId: surface.crmId, label: surface.label, ownedByOperator: surface.ownedByOperator, tools: protocol, callTool: (tool, args) => surface.call(tool, args) });
  }
  return { ports, skipped };
}

// ── the loop ────────────────────────────────────────────────────────────────────────────────────────────────────────
let lastIdleReason: string | null = null;
let lastPass: { at: string; crms: string[]; skipped: string[]; runs: number; exports: number } | null = null;
export function crmBotLoopStatus() { return { lastPass, idle: lastIdleReason }; }

/** One pass over every bot-capable CRM. Never throws. */
export async function runCrmBotPass(opts: { env?: NodeJS.ProcessEnv; now?: number } = {}): Promise<NonNullable<typeof lastPass>> {
  const { ports, skipped } = await botCrmPorts(opts).catch((error) => ({ ports: [] as BotCrmPort[], skipped: [String(error)] }));
  let runs = 0;
  let exports = 0;
  if (ports.length) {
    // The sandbox and the coder load only when a CRM offers bots, never just because a binding attached.
    const { runBotProtocolTick } = await import('./crm-bot-runner.js');
    for (const port of ports) {
      const result = await runBotProtocolTick(port).catch(() => null);
      runs += result?.runs.reported.length ?? 0;
      exports += result?.exports.reported.length ?? 0;
    }
  }
  const idle = ports.length ? null : skipped.length ? `no attached CRM offers the bot protocol (${skipped.join('; ')})` : 'no CRM is connected: connect one ("connect my CRM", or attach a CRM binding), and its bots run here';
  if (idle !== lastIdleReason) {
    if (idle) logger.warn('crm-bot-loop', `CRM bots idle: ${idle}`);
    else logger.info('crm-bot-loop', `CRM bots: running for ${ports.map((p) => p.label).join(', ')}`);
    lastIdleReason = idle;
  }
  lastPass = { at: new Date(opts.now ?? Date.now()).toISOString(), crms: ports.map((p) => p.crmId), skipped, runs, exports };
  return lastPass;
}

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;
/** Start the loop (idempotent). Off with SOLOMON_CRM_BOTS=off; never under NODE_ENV=test. */
export function startCrmBotLoop(env: NodeJS.ProcessEnv = process.env): boolean {
  if (timer || String(env.SOLOMON_CRM_BOTS ?? '').trim().toLowerCase() === 'off' || env.NODE_ENV === 'test') return false;
  const pass = async () => {
    if (running) return;
    running = true;
    try { await runCrmBotPass({ env }); } finally { running = false; }
  };
  timer = setInterval(() => { void pass(); }, BOT_LOOP_INTERVAL_MS);
  timer.unref?.();
  setTimeout(() => { void pass(); }, 20_000).unref?.();
  return true;
}
export function stopCrmBotLoop(): void { if (timer) clearInterval(timer); timer = null; }
