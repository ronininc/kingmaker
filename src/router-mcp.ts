// ============================================================
//  router-mcp.ts — W3 CRM fallback router, registered as ONE MCP tool
//  beside the agents256 desks, in the CRM's own idiom (mirrors
//  crm-wiring/agents256-mcp.ts: McpServer.registerTool + zod schema,
//  one audit row per call via an onUse hook).
//
//  STATUS: package built, NOT live. This module is not compiled or
//  mounted anywhere — there is no ronininc-crm working tree on this
//  machine and mounting is deploy-gated (see W3-WIRING-INVENTORY.md).
//
//  Landing adjustments (to make in-repo at deploy, modelled on the
//  agents256 landing notes):
//    • Copy src/*.mjs beside this module (worker/w3-routing/) and the
//      registry JSON next to worker/agents256-registry.json; adjust the
//      two import paths below.
//    • handleRoutingMcp: mirror worker/agent-mcp.ts — same host
//      allowlist, same authenticateMcp, Ronin-tenant check, and a
//      surface scope gate (`router:route`). Proposed route:
//      /mcp/router. Do NOT mount on /mcp/kingmaker (sanitised diode).
//    • The availability provider is the CRM health producer's output
//      (the seam named in src/availability.mjs): at deploy it reads the
//      installation's dock/heartbeat state; the file provider is the
//      local stand-in used by this package's tests and receipts.
//    • The denylist is supplied by CRM config at deploy; NO names are
//      baked into this package.
// ============================================================

import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
// @ts-expect-error — landing path: the W3 core ships as .mjs beside this module.
import { FallbackRouter, Ledger } from './w3-routing/router.mjs';
// @ts-expect-error — landing path: CRM-side availability producer output.
import { fileProvider } from './w3-routing/availability.mjs';
// @ts-expect-error — landing path: same registry the agents256 module loads.
import rawRegistry from './agents256-registry.json';

const result = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] });

export const ROUTER_TOOL_NAME = 'route_task_fallback';

/**
 * Register the W3 fallback router as a single MCP tool.
 * A call either returns a route record whose `dispatch` is exactly the
 * agents256 dispatch package for the chosen desk, or a non-dispatch
 * outcome (parked / fallback is itself a dispatch to the named
 * generalist / not_engaged) — the record states which, and why.
 */
export function registerRouterTool(
  server: McpServer,
  opts: {
    availabilityPath: string;
    denylist?: string[];
    ledgerPath?: string | null;
    onUse?: (tool: string) => Promise<void>;
  },
): void {
  const router = new FallbackRouter({
    registry: rawRegistry as never,
    availabilityProvider: fileProvider(opts.availabilityPath),
    denylist: opts.denylist ?? [],
    ledger: new Ledger(opts.ledgerPath ?? null),
  });

  server.registerTool(ROUTER_TOOL_NAME, {
    title: 'Route task to best-fit agent (CRM fallback)',
    description:
      'CRM fallback routing (W3): engage ONLY when the local Kingmaker installation reports unavailable. ' +
      'Classifies the task against the agents256-derived taxonomy, scores all 256 desks deterministically over their embedded definitions, ' +
      'and returns a route record: a dispatch package in the agents256 shape for the best-fit desk, the named generalist fallback on ambiguity, ' +
      'a park with a named reason for the reserved set (money out, key lifecycle/signing, public publishing, denylist calls, irreversible/destructive), ' +
      'or not_engaged when Kingmaker is available or its availability is unknown. Bots are routed; they never self-coordinate.',
    inputSchema: z.object({
      task: z.string().min(1).max(4000),
      artefact: z.string().max(200000).optional(),
      context: z.string().max(20000).optional(),
      hints: z.object({
        class: z.string().max(80).optional(),
        domain: z.string().max(80).optional(),
        keywords: z.array(z.string().max(80)).max(20).optional(),
        action: z.string().max(80).optional(),
      }).optional(),
    }),
    annotations: { readOnlyHint: false, openWorldHint: false },
  }, async (args: { task: string; artefact?: string; context?: string; hints?: Record<string, unknown> }) => {
    if (opts.onUse) await opts.onUse(ROUTER_TOOL_NAME);
    const record = router.route({
      task: args.task,
      artefact: args.artefact,
      context: args.context,
      hints: (args.hints ?? {}) as never,
    });
    return result(record);
  });
}
