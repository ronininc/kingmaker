// lib/tool-registry.mjs — THE TOOL-CALLING LAYER'S ONE REGISTRY for the sockets surface
// (the wiring doctrine: a capability is not done until the tool-calling layer can call
// it — and an operator, or a brain picking tools, needs ONE table to pick from, not one
// descriptor list per module).
//
// Each module registers its own tools in the lib/tool-call.mjs descriptor shape:
//   • lib/brain-socket.mjs    socketTools()        — kingmaker_brains, kingmaker_draw
//   • lib/request-path.mjs    requestPathTools()   — kingmaker_task_identity, kingmaker_run_task
//   • lib/submit-request.mjs  submitRequestTools() — ronin_submit_request
// This registry aggregates them (whichever surfaces the caller has built) and routes a
// call to the owning module's runner, each behind its own registered-schema check.
// The request-path tools are the console's window into task identity: the identity tool
// is read-only (verdict only — no hunt, no dispatch), the run tool is the full path
// (verdict → hunt-or-serve decision → dispatch → corpus write-back).

import { requestPathTools, runRequestPathTool } from './request-path.mjs';
import { socketTools, runSocketTool } from './brain-socket.mjs';
import { submitRequestTools, runSubmitRequestTool } from './submit-request.mjs';

/**
 * Every registered tool across the sockets surface, in pick order (brains first — the
 * draw mechanism; then the request path that decides whether to draw; then submit).
 * `parts`: { socket?, path?, submitter? } — a surface is included when its part is given.
 */
export function allKingmakerTools({ socket = null, path = null, submitter = null } = {}) {
  return [
    ...(socket ? socketTools(socket) : []),
    ...(path ? requestPathTools() : []),
    ...(submitter ? submitRequestTools() : []),
  ];
}

/** Which module owns a registered tool name, or null when no surface registered it. */
export function toolOwner(name, { socket = null, path = null, submitter = null } = {}) {
  if (socket && socketTools(socket).some((t) => t.function.name === name)) return 'socket';
  if (path && requestPathTools().some((t) => t.function.name === name)) return 'request-path';
  if (submitter && submitRequestTools().some((t) => t.function.name === name)) return 'submit-request';
  return null;
}

/** Execute any registered tool by name through its owner's runner (schema-checked there). */
export async function runKingmakerTool(parts, name, args = {}) {
  const owner = toolOwner(name, parts);
  if (!owner) return { ok: false, reason: `unknown tool: ${name} (not in the registry)` };
  if (owner === 'socket') return runSocketTool(parts.socket, name, args);
  if (owner === 'request-path') return runRequestPathTool(parts.path, name, args);
  return runSubmitRequestTool(parts.submitter, name, args);
}
