// MAC HANDS — which native-macOS control server drives the Mac, and the ONE seam every governed `mac_app` device
// action goes through (voice "open Notes, click New Note", the WhatsApp app send, recipe replay).
//
// SOLOMON_MAC_HANDS=peekaboo → Peekaboo (peekaboo-control-actuator.ts; SOLOMON_PEEKABOO_MCP_CMD, default
// `peekaboo mcp`). Unset (or anything else) → ghost-os (ghost-control-actuator.ts; SOLOMON_GHOST_MCP_CMD), unchanged.
// Both run the same executor, the same fences and the same one-confirmation-one-commit rule; the result shape is
// the same (`ghostAvailable` = the hands were reachable), so callers do not care which hands ran.
import { runGhostControlAction, type GhostSessionFactory } from './ghost-control-actuator.js';
import { resolveGhostControlCommand } from './ghost-control-mcp-client.js';
import { runPeekabooControlAction } from './peekaboo-control-actuator.js';
import { macHands, peekabooConfigured, type MacHandsKind } from './peekaboo-hands-client.js';

export { macHands, type MacHandsKind };

/** A governed mac_app runner: runGhostControlAction's contract. */
export type MacHandsRunner = typeof runGhostControlAction;

/** Are the selected hands configured (installed / pointed at)? No spawn. */
export function macHandsConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return macHands(env) === 'peekaboo' ? peekabooConfigured(env) : resolveGhostControlCommand() !== null;
}

/** How the hands are named to the operator. */
export function macHandsLabel(env: NodeJS.ProcessEnv = process.env): string {
  return macHands(env) === 'peekaboo' ? 'Hands of Horus' : 'ghost-os';
}

/** The env var that points Solomon at the selected hands (for an honest "isn't set up" line). */
export function macHandsCommandEnv(env: NodeJS.ProcessEnv = process.env): string {
  return macHands(env) === 'peekaboo' ? 'SOLOMON_PEEKABOO_MCP_CMD' : 'SOLOMON_GHOST_MCP_CMD';
}

/**
 * Run one governed mac_app action through the selected hands. A caller-supplied session factory is used as given
 * (tests and the cockpit pass their own); otherwise each hands builds its default session.
 */
export const runMacHandsAction: MacHandsRunner = (action, opts = {}, sessionFactory?: GhostSessionFactory) => (
  macHands() === 'peekaboo'
    ? runPeekabooControlAction(action, opts, sessionFactory)
    : runGhostControlAction(action, opts, sessionFactory)
);
