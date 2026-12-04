// ── GENERIC-MCP CRM BINDING — the remote-CRM adapter ──────────────────────────
//
// Binds ANY CRM that speaks the generic MCP transport (generic-mcp-connector.ts) into Solomon's
// fulfilment spine. It is the remote counterpart to the local SQLite binding (crm-connector-local),
// and it implements BOTH surfaces the operator's product needs:
//   • OperableCrmConnector — leads + note-reports + write-back + the note lifecycle (the fulfilment
//     routes + drain loop drive this), and
//   • CrmCaptureAdapter    — the planCrm contact capture (voice/text "add X to the CRM").
// registerMcpCrmBinding wires both for a tenant, so ONE call points that tenant's whole CRM spine at
// its remote server — the operator's own Ronin CRM, or any client CRM that exposes the tool contract.
//
// The remote server is reached over its vaulted config (serverUrl + bearer headers), never hardcoded
// and never routed through the model. Every write is already gated ABOVE this layer (planCrm's
// proposal, the governed dispatch turn); this is the transport, exactly as SqliteLeadStore is locally.

import { GenericMcpConnector, type McpToolCallResult } from './generic-mcp-connector.js';
import { registerTenantCrmConnector } from './crm-connector-local.js';
import { registerCrmCaptureAdapter, type CrmCaptureAdapter } from './crm-capture-adapter.js';
import { registerCrmAssistantAdapter, type CrmAssistantAdapter, type CrmAssistantContext, type CrmAssistantContribution, type CrmAssistantMemoryWrite } from './crm-assistant-bridge.js';
import { registerBotCrm } from './crm-bot-loop.js';
import { attachCrm } from './crm-attachments.js';
import type { BotRole } from './crm-bot-protocol.js';
import type { McpToolListResult } from './generic-mcp-connector.js';
import { logger } from '../utils/logging.js';
import {
  assertBindingConsistent,
  sanitizeWriteBack,
  type CrmBinding,
  type CrmLead,
  type LeadNote,
  type LeadUpsertInput,
  type OperableCrmConnector,
  type WriteBackResult,
} from './crm-connector.js';

/** The tool names this binding calls on the remote MCP CRM. Defaults use a `crm.` convention; a
 *  server with different names overrides them at registration. */
export interface McpCrmToolNames {
  pullLeadsWithNewNotes: string;
  upsertLead: string;
  writeBack: string;
  fileNote: string;
  markNoteProcessed: string;
  captureContact: string;
  assistantContext: string;
  assistantContribute: string;
  assistantWriteMemory: string;
}

export const DEFAULT_MCP_CRM_TOOLS: McpCrmToolNames = {
  pullLeadsWithNewNotes: 'crm.pullLeadsWithNewNotes',
  upsertLead: 'crm.upsertLead',
  writeBack: 'crm.writeBack',
  fileNote: 'crm.fileNote',
  markNoteProcessed: 'crm.markNoteProcessed',
  captureContact: 'crm.captureContact',
  assistantContext: 'crm.assistantContext',
  assistantContribute: 'crm.assistantContribute',
  assistantWriteMemory: 'crm.assistantWriteMemory',
};

/** The one method this binding needs from an MCP client — GenericMcpConnector satisfies it, and a
 *  test can inject a fake with no network. */
export interface McpCallable {
  callTool(toolName: string, toolArguments?: Record<string, unknown>): Promise<McpToolCallResult>;
  /** The server's tool list; lets Solomon discover what the CRM offers (e.g. the bot protocol) by declared role. */
  listTools?(): Promise<McpToolListResult>;
}

/** Pull the actual data out of an MCP tool result: structuredContent if present, else the first text
 *  content parsed as JSON, else the raw result. */
function extractMcpData(call: McpToolCallResult): unknown {
  const r = call.result as { structuredContent?: unknown; content?: Array<{ type?: string; text?: string }> } | undefined;
  if (r && typeof r === 'object' && 'structuredContent' in r && r.structuredContent !== undefined) return r.structuredContent;
  const text = r?.content?.find((c) => c?.type === 'text' && typeof c.text === 'string')?.text;
  if (typeof text === 'string') { try { return JSON.parse(text); } catch { return text; } }
  return r ?? null;
}

export class McpCrmConnector implements OperableCrmConnector {
  readonly binding: CrmBinding;
  private readonly mcp: McpCallable;
  private readonly tools: McpCrmToolNames;
  constructor(binding: CrmBinding, mcp: McpCallable, tools: McpCrmToolNames) {
    this.binding = binding; this.mcp = mcp; this.tools = tools;
  }

  private async call(tool: string, args: Record<string, unknown>, op: string): Promise<unknown> {
    const res = await this.mcp.callTool(tool, args);
    if (!res.ok || res.isError) throw new Error(`MCP CRM ${op} failed (${tool}): ${res.error ?? 'the tool reported isError'}`);
    return extractMcpData(res);
  }

  private toLead(x: unknown): CrmLead | null {
    if (!x || typeof x !== 'object') return null;
    const o = x as Record<string, unknown>;
    if (o.id == null || o.name == null) return null;
    const lead: CrmLead = { id: String(o.id), crmId: this.binding.crmId, name: String(o.name) };
    if (typeof o.business === 'string') lead.business = o.business;
    if (typeof o.phone === 'string') lead.phone = o.phone;
    if (typeof o.email === 'string') lead.email = o.email;
    if (typeof o.domain === 'string') lead.domain = o.domain;
    if (o.location && typeof o.location === 'object') lead.location = o.location as CrmLead['location'];
    if (typeof o.accountRef === 'string') lead.accountRef = o.accountRef;
    lead.source = typeof o.source === 'string' ? o.source : 'mcp';
    if (o.meta && typeof o.meta === 'object') lead.meta = o.meta as Record<string, string>;
    return lead;
  }

  private toNote(x: unknown): LeadNote | null {
    if (!x || typeof x !== 'object') return null;
    const o = x as Record<string, unknown>;
    if (o.id == null || o.leadId == null || o.text == null) return null;
    return {
      id: String(o.id), leadId: String(o.leadId), text: String(o.text),
      authorLabel: typeof o.authorLabel === 'string' ? o.authorLabel : undefined,
      createdAt: typeof o.createdAt === 'string' ? o.createdAt : new Date().toISOString(),
    };
  }

  async pullLeadsWithNewNotes(): Promise<Array<{ lead: CrmLead; note: LeadNote }>> {
    const data = await this.call(this.tools.pullLeadsWithNewNotes, {}, 'pullLeadsWithNewNotes');
    const rows = Array.isArray(data) ? data : Array.isArray((data as { items?: unknown[] })?.items) ? (data as { items: unknown[] }).items : [];
    const out: Array<{ lead: CrmLead; note: LeadNote }> = [];
    for (const row of rows) {
      const r = row as { lead?: unknown; note?: unknown };
      const lead = this.toLead(r?.lead); const note = this.toNote(r?.note);
      if (lead && note) out.push({ lead, note });
    }
    return out;
  }

  async upsertLead(lead: LeadUpsertInput): Promise<{ id: string }> {
    const data = await this.call(this.tools.upsertLead, { lead }, 'upsertLead') as { id?: unknown; leadId?: unknown } | null;
    const id = data?.id ?? data?.leadId;
    if (id == null) throw new Error('MCP CRM upsertLead returned no id.');
    return { id: String(id) };
  }

  async writeBack(result: WriteBackResult): Promise<void> {
    // Fail-closed even over the wire: a client CRM never receives dev links / internal pricing.
    await this.call(this.tools.writeBack, { result: sanitizeWriteBack(this.binding, result) }, 'writeBack');
  }

  async fileNote(note: Omit<LeadNote, 'id'> & { id?: string }): Promise<LeadNote> {
    const data = await this.call(this.tools.fileNote, { note }, 'fileNote');
    const filed = this.toNote(data);
    // A server that returns only an id still yields a usable note (echo the input + the id).
    if (filed) return filed;
    const id = (data as { id?: unknown; noteId?: unknown } | null)?.id ?? (data as { noteId?: unknown } | null)?.noteId;
    if (id == null) throw new Error('MCP CRM fileNote returned no note id.');
    return { id: String(id), leadId: note.leadId, text: note.text, authorLabel: note.authorLabel, createdAt: note.createdAt || new Date().toISOString() };
  }

  async markNoteProcessed(noteId: string): Promise<void> {
    await this.call(this.tools.markNoteProcessed, { noteId }, 'markNoteProcessed');
  }
}

/** The planCrm contact-capture adapter over the same remote MCP CRM. */
export function createMcpCrmCaptureAdapter(mcp: McpCallable, tools: McpCrmToolNames, binding: CrmBinding): CrmCaptureAdapter {
  const id = `mcp:${binding.crmId}`;
  return {
    id, label: `${binding.label} (MCP)`,
    async capture({ tenantId, name, phone }) {
      const res = await mcp.callTool(tools.captureContact, { name, phone, tenantId });
      if (!res.ok || res.isError) throw new Error(`MCP CRM capture failed (${tools.captureContact}): ${res.error ?? 'the tool reported isError'}`);
      const data = extractMcpData(res) as { contactId?: unknown; id?: unknown; auditHash?: unknown } | null;
      const contactId = data?.contactId ?? data?.id ?? null;
      return { contactId: contactId != null ? String(contactId) : null, auditHash: typeof data?.auditHash === 'string' ? data.auditHash : undefined, adapterId: id };
    },
  };
}

/** Optional assistant plane for ANY MCP CRM. A server implements these three normalized tools; the
 * core never learns its vendor API. Registration is explicit because many CRMs expose data/tools
 * but do not have an assistant or shared-memory capability. */
export function createMcpCrmAssistantAdapter(mcp: McpCallable, tools: McpCrmToolNames, binding: CrmBinding): CrmAssistantAdapter {
  const call = async <T>(tool: string, args: Record<string, unknown>): Promise<T> => {
    const res = await mcp.callTool(tool, args);
    if (!res.ok || res.isError) throw new Error(`MCP CRM assistant call failed (${tool}): ${res.error ?? 'the tool reported isError'}`);
    return extractMcpData(res) as T;
  };
  return {
    id: binding.crmId,
    label: `${binding.label} assistant (MCP)`,
    readContext: (subjectId) => call<CrmAssistantContext>(tools.assistantContext, { subjectId }),
    contribute: (input) => call<CrmAssistantContribution>(tools.assistantContribute, input),
    writeMemory: (input: CrmAssistantMemoryWrite) => call<{ context: CrmAssistantContext; receipt?: string }>(tools.assistantWriteMemory, { ...input }),
  };
}

export interface McpCrmBindingInput {
  tenantId: string;
  binding: CrmBinding;
  /** The remote MCP server URL (http/https). Required unless `mcp` is injected (tests). */
  serverUrl?: string;
  /** Extra headers forwarded on every call — e.g. the vaulted Ronin CRM bearer token. */
  headers?: Record<string, string>;
  /** Tool-name overrides for a server that doesn't use the `crm.` convention. */
  tools?: Partial<McpCrmToolNames>;
  /** Injectable MCP client (tests). When omitted, a GenericMcpConnector is built from serverUrl. */
  mcp?: McpCallable;
  /** Register the optional normalized CRM-assistant context/contribution/shared-memory plane. */
  assistant?: boolean;
  /** Bot-protocol tool names for a server that neither declares the roles nor uses the `crm.` convention. */
  botTools?: Partial<Record<BotRole, string>>;
}

/**
 * Point a tenant's CRM spine at a remote MCP CRM: registers the OperableCrmConnector (routes + drain
 * loop) AND the CrmCaptureAdapter (planCrm contacts) for that tenant. Validates the binding first.
 */
export function registerMcpCrmBinding(input: McpCrmBindingInput): McpCrmConnector {
  assertBindingConsistent(input.binding);
  const tools: McpCrmToolNames = { ...DEFAULT_MCP_CRM_TOOLS, ...(input.tools ?? {}) };
  const mcp: McpCallable = input.mcp ?? new GenericMcpConnector({
    serverUrl: input.serverUrl ?? ((): string => { throw new Error('registerMcpCrmBinding requires serverUrl (or an injected mcp).'); })(),
    headers: input.headers,
  });
  const connector = new McpCrmConnector(input.binding, mcp, tools);
  registerTenantCrmConnector(input.tenantId, connector);
  registerCrmCaptureAdapter(input.tenantId, createMcpCrmCaptureAdapter(mcp, tools, input.binding));
  if (input.assistant === true) registerCrmAssistantAdapter(input.tenantId, createMcpCrmAssistantAdapter(mcp, tools, input.binding));
  // Its bots run here when its binding allows (the operator's own CRMs; a client's with 'custom-bots'); the protocol is
  // discovered from its own tool list on each pass.
  registerBotCrm({ tenantId: input.tenantId, binding: input.binding, connection: mcp, overrides: input.botTools });
  // Its floor (owner-approved tasks, rep requests) is worked by the floor loop when its binding allows (solomon-floor-loop.ts).
  attachCrm({ tenantId: input.tenantId, binding: input.binding, connection: mcp, endpoint: input.serverUrl ?? null });
  logger.info('crm', `MCP CRM binding registered for tenant ${input.tenantId}: ${input.binding.crmId} (${input.binding.party})`);
  return connector;
}
