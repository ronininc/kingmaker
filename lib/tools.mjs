// lib/tools.mjs — the companion's tool registry: the definitions K Office offers Kingmaker's tool-calling
// layer, and the dispatch that answers them.
//
// This mirrors the host MCP layer's shape (TOOLS + callTool in the host's lib/mcp.mjs, where Slice 1 first
// registered kingmaker_office in-tree): a frozen list of definitions, each defined ONCE in its home module,
// and one dispatch entry. lib/register.mjs hands these definitions to the host at companion load; a tool
// that is defined but never handed over is NOT wired, and the README's inventory says which are which.
//
// Read-only by design, as Slice 1 set it: no tool here mints, revokes, approves, grants, or executes.
// Staffing the office is Kingmaker's own act (through the gated door in lib/access.mjs), never a client's.
import { K_OFFICE_TOOL, officeToolResult, openOfficeStore, defaultOfficeDir } from './k-office.mjs';
import { BINARY_IDENTIFY_TOOL, binaryIdentifyToolResult } from './binary-identify.mjs';

/** Every tool the companion offers the host. Frozen: the registry is data, not a suggestion. */
export const COMPANION_TOOLS = Object.freeze([K_OFFICE_TOOL, BINARY_IDENTIFY_TOOL]);

/** Where each tool is defined — the inventory states it per tool, never generically. */
const TOOL_HOMES = {
  kingmaker_office: 'lib/k-office.mjs',
  kingmaker_binary_identify: 'lib/binary-identify.mjs',
};

const text = (v) => ({ content: [{ type: 'text', text: JSON.stringify(v) }] });

/**
 * Answer one tool call. `deps.office` injects an office store (tests, alternate homes); the default opens
 * the installation's own office folder. Unknown tools are refused, never guessed at.
 */
export async function dispatchTool(name, args = {}, deps = {}) {
  switch (String(name ?? '')) {
    case 'kingmaker_office': {
      const view = args?.view === 'tokens' ? 'tokens' : 'seats';
      const store = deps.office ?? openOfficeStore(deps.officeDir ?? defaultOfficeDir());
      return text(officeToolResult({ view }, store));
    }
    case 'kingmaker_binary_identify': {
      return text(await binaryIdentifyToolResult(args, deps));
    }
    default:
      return text({ error: `unknown tool: ${name}` });
  }
}

/** The wired/not-wired inventory for exactly these tools, for the installer's report and the README. */
export function toolInventory() {
  return COMPANION_TOOLS.map((t) => ({
    name: t.name,
    readOnly: Boolean(t.annotations?.readOnlyHint),
    registry: `wired — defined in ${TOOL_HOMES[t.name] ?? 'its home module'}, registered in lib/tools.mjs COMPANION_TOOLS`,
    host: 'wired at companion load — lib/register.mjs hands every COMPANION_TOOLS definition to the host (host.services.tools.register when the host offers it; host.expose fallback)',
    dispatch: 'wired — lib/tools.mjs dispatchTool answers it',
  }));
}
