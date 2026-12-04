// /api/runtime — the runtime orchestrator's sessions, events and the live workspace (reads + SSE stream).
//
// The tenant is ALWAYS the server-bound one (requireBoundTenantIdFromRequest): an authenticated request is pinned
// to its session's tenant; an unauthenticated DIRECT LOCAL caller (loopback socket, no relay header) is a guest
// bound to the local primary tenant, and any other unauthenticated caller (a tunnel, a remote browser) is refused.
// In sovereign-loopback mode the loopback owner is resolved as a session by optionalAuthSessionMiddleware, so a
// token-less local client is unchanged. ?tenantId / body tenantId / x-tenant-id are only the REQUEST: one that does not match the bound
// tenant is refused 403 TENANT_ACCESS_DENIED — it never switches tenants. (Before this, every route took the
// tenant straight from the query/header, so any caller could read any tenant's runtime workspace by naming it.)
import { Router, type Request, type Response } from 'express';
import { getEvidencePacketById } from '../storage/evidence-runtime.js';
import { getRealityGraph } from '../reality_engine/reality-construction-engine.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import { isDirectLocalPeer } from '../runtime/local-peer.js';
import { resolveApprovalIdentity } from '../runtime/approval-identity.js';
import { executeRuntimeRequest, getRuntimeSession, listRuntimeEvents, listRuntimeSessions, listRuntimeWorkspaceUpdates } from '../runtime_orchestrator/runtime-orchestrator.js';
import { buildLiveWorkspaceSnapshot, buildWorkspaceTimeline, listWorkspaceEvents, subscribeWorkspaceEvents } from '../live_workspace/workspace-stream.js';

export const runtimeRouter = Router();

/** The bound tenant, or null after a 403 TENANT_ACCESS_DENIED has been sent. */
function boundTenant(req: Request, res: Response, includeBody = false): string | null {
  try {
    return requireBoundTenantIdFromRequest(req, res, { includeBody, includeQuery: true, guestTenantId: isDirectLocalPeer(req) ? LOCAL_PRIMARY_TENANT : undefined });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return null;
    throw error;
  }
}

runtimeRouter.post('/execute', async (req, res) => {
  const tenantId = boundTenant(req, res, true);
  if (!tenantId) return undefined;
  try {
    // The requester is the authenticated session identity, never a body field (the /api/operating founder-review
    // rule): a signed-in caller runs as itself; a direct-local caller with no token resolves exactly as on the approval
    // routes (resolveApprovalIdentity: the loopback owner, ROOT_LOCAL); only when nothing resolves does the historical
    // 'operator' owner remain. A body userId naming anyone else is refused, so a caller cannot record a runtime
    // session under another user.
    const userId = resolveApprovalIdentity(req)?.approverId ?? 'operator';
    const namedUser = typeof req.body?.userId === 'string' ? req.body.userId.trim() : '';
    if (namedUser && namedUser !== userId) {
      return res.status(403).json({ ok: false, error: 'REQUESTER_MISMATCH', message: 'The runtime user is the authenticated session identity; another user cannot be named.' });
    }
    const input = String(req.body?.input ?? req.body?.query ?? '').trim();
    if (!input) return res.status(400).json({ ok: false, message: 'Runtime input is required.' });
    const result = await executeRuntimeRequest({
      tenantId,
      userId,
      input,
      inputMode: req.body?.inputMode === 'voice' ? 'voice' : 'chat',
      sessionId: req.body?.sessionId ? String(req.body.sessionId) : undefined,
      conversationId: req.body?.conversationId ? String(req.body.conversationId) : undefined,
      sources: Array.isArray(req.body?.sources) ? req.body.sources : undefined,
      simulateTtsFailure: Boolean(req.body?.simulateTtsFailure),
    });
    return res.json({ ok: true, data: result });
  } catch (error) {
    return res.status(500).json({ ok: false, message: error instanceof Error ? error.message : String(error) });
  }
});

runtimeRouter.get('/sessions', (req, res) => {
  const tenantId = boundTenant(req, res);
  if (!tenantId) return undefined;
  return res.json({ ok: true, data: listRuntimeSessions(tenantId) });
});

runtimeRouter.get('/sessions/:id', (req, res) => {
  const tenantId = boundTenant(req, res);
  if (!tenantId) return undefined;
  const session = getRuntimeSession(tenantId, req.params.id);
  return session ? res.json({ ok: true, data: session }) : res.status(404).json({ ok: false, message: 'RuntimeSession not found' });
});

runtimeRouter.get('/sessions/:id/events', (req, res) => {
  const tenantId = boundTenant(req, res);
  if (!tenantId) return undefined;
  return res.json({ ok: true, data: listRuntimeEvents(tenantId, req.params.id) });
});

runtimeRouter.get('/sessions/:id/workspace', (req, res) => {
  const tenantId = boundTenant(req, res);
  if (!tenantId) return undefined;
  return res.json({ ok: true, data: listRuntimeWorkspaceUpdates(tenantId, req.params.id) });
});


runtimeRouter.get('/sessions/:id/workspace-events', (req, res) => {
  const tenantId = boundTenant(req, res);
  if (!tenantId) return undefined;
  return res.json({ ok: true, data: listWorkspaceEvents(tenantId, req.params.id, Number(req.query.after ?? 0)) });
});

runtimeRouter.get('/sessions/:id/timeline', (req, res) => {
  const tenantId = boundTenant(req, res);
  if (!tenantId) return undefined;
  return res.json({ ok: true, data: buildWorkspaceTimeline(tenantId, req.params.id) });
});

runtimeRouter.get('/sessions/:id/live-workspace', (req, res) => {
  const tenantId = boundTenant(req, res);
  if (!tenantId) return undefined;
  const updates = listRuntimeWorkspaceUpdates(tenantId, req.params.id);
  return res.json({ ok: true, data: buildLiveWorkspaceSnapshot({ tenantId, sessionId: req.params.id, lastWorkspaceUpdate: updates.at(-1) }) });
});

runtimeRouter.get('/sessions/:id/workspace-stream', (req, res) => {
  const tenantId = boundTenant(req, res);
  if (!tenantId) return undefined;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.write(`event: snapshot\ndata: ${JSON.stringify(buildLiveWorkspaceSnapshot({ tenantId, sessionId: req.params.id, lastWorkspaceUpdate: listRuntimeWorkspaceUpdates(tenantId, req.params.id).at(-1) }))}\n\n`);
  const unsubscribe = subscribeWorkspaceEvents(tenantId, req.params.id, (event) => res.write(`event: workspace_event\ndata: ${JSON.stringify(event)}\n\n`));
  req.on('close', unsubscribe);
  return undefined;
});

runtimeRouter.get('/sessions/:id/latest-evidence', (req, res) => {
  const tenantId = boundTenant(req, res);
  if (!tenantId) return undefined;
  const session = getRuntimeSession(tenantId, req.params.id);
  if (!session?.latest_evidence_packet_id) return res.status(404).json({ ok: false, message: 'Latest EvidencePacket not found' });
  const packet = getEvidencePacketById(tenantId, session.latest_evidence_packet_id);
  return packet ? res.json({ ok: true, data: packet }) : res.status(404).json({ ok: false, message: 'Latest EvidencePacket not found' });
});

runtimeRouter.get('/sessions/:id/latest-reality-graph', (req, res) => {
  const tenantId = boundTenant(req, res);
  if (!tenantId) return undefined;
  const session = getRuntimeSession(tenantId, req.params.id);
  if (!session?.latest_reality_graph_id) return res.status(404).json({ ok: false, message: 'Latest RealityGraph not found' });
  const graph = getRealityGraph(tenantId, session.latest_reality_graph_id);
  return graph ? res.json({ ok: true, data: graph }) : res.status(404).json({ ok: false, message: 'Latest RealityGraph not found' });
});
