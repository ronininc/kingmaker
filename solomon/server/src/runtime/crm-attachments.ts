// ATTACHED CRMs — every CRM a binding attached over MCP (registerMcpCrmBinding, crm-connector-mcp.ts), whichever CRM it
// is. A loop that works every attached CRM (the floor loop) reads this list and applies its own policy to each binding.
// Light on purpose: the binding imports it, so nothing heavy loads just because a CRM attached.

import type { CrmBinding } from './crm-connector.js';
import type { McpToolCallResult, McpToolListResult } from './generic-mcp-connector.js';

export interface AttachedCrm {
  tenantId: string;
  binding: CrmBinding;
  connection: {
    callTool(toolName: string, toolArguments?: Record<string, unknown>): Promise<McpToolCallResult>;
    listTools?(): Promise<McpToolListResult>;
  };
  /** The MCP server URL it was attached at (null for an injected connection) — two attachments at one URL are one CRM. */
  endpoint: string | null;
}

const attached = new Map<string, AttachedCrm>();

/** Called by every CRM binding as it attaches; re-attaching the same CRM for the same tenant replaces it. */
export function attachCrm(crm: AttachedCrm): void { attached.set(`${crm.tenantId}::${crm.binding.crmId}`, crm); }
export function attachedCrms(): AttachedCrm[] { return [...attached.values()]; }
export function __resetAttachedCrmsForTests(): void { attached.clear(); }

/** The CRM's web app origin from its MCP server URL: https, or http only on this machine; null otherwise. A link Solomon
 *  opens on the owner's screen is built only on this origin, never on one a report names. */
export function crmWebOrigin(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
    return u.protocol === 'https:' || (u.protocol === 'http:' && local) ? u.origin : null;
  } catch {
    return null;
  }
}

/** One CRM server, however its URL was written (scheme + host + path, no trailing slash); null when there is none. */
export function crmEndpointKey(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}
