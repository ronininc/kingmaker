// /api/control — the operator surface of the control-surface authority (WP1, contract cs-v2 §E3).
//
//   GET  /status                        armed, enforcement, pending count, the caller's principal kind
//   GET  /proposals?conversationId=     PENDING proposals for the bound tenant
//   GET  /events                        SSE (15 s heartbeat), tenant-scoped — never crosses tenants (the CRM bots'
//                                       word-asks, 'bot_orders.asks', ride it too; a non-operator sees only a count)
//   POST /proposals/:id/confirm         {typedChallenge?} — operator_typed ONLY (the on-screen Confirm, FD-4)
//   POST /proposals/:id/cancel          anyone (cancelling is the safe direction)
//   POST /disarm                        {reason} — anyone
//   POST /arm                           operator_typed ONLY
//
// The tenant is ALWAYS the server-bound one (requireBoundTenantIdFromRequest). The principal is ALWAYS
// derived by the registered PrincipalVerifier; a missing authority fails closed (503). A non-operator
// viewer sees proposals without their challenge words or arguments.

import { Router, type Request, type Response } from 'express';
import {
  CONTROL_SURFACE_CONTRACT_VERSION, CS_KEYS, getControlService,
  type ActionBroker, type ActionProposal, type Principal, type PrincipalVerifier,
} from '../runtime/control-surface/contracts.js';
import type { ControlSourceEvent as ControlEvent, ControlSourceEventBus as ControlEventBus } from '../runtime/control-surface/authority/event-bus.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { isDirectLocalPeer } from '../runtime/local-peer.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import { localGuardActive } from '../runtime/control-surface/authority/local-guard.js';
import { principalEnforced } from '../runtime/control-surface/authority/principal-verifier.js';
import { activeStudioProjects } from '../runtime/studio-project/store.js';

export const CONTROL_SSE_HEARTBEAT_MS = 15_000;

interface Services { broker: ActionBroker; verifier: PrincipalVerifier; events: ControlEventBus }

function services(): Services | null {
  const broker = getControlService<ActionBroker>(CS_KEYS.broker);
  const verifier = getControlService<PrincipalVerifier>(CS_KEYS.principal);
  const events = getControlService<ControlEventBus>(CS_KEYS.events);
  return broker && verifier && events ? { broker, verifier, events } : null;
}

function unavailable(res: Response): Response {
  return res.status(503).json({ ok: false, error: 'authority_unavailable', message: 'The control authority is not running.' });
}

/** Bound tenant + user. `localGuest` lets a direct local caller with no session reach the stop routes. */
function bind(req: Request, res: Response, localGuest = false): { tenantId: string; userId: string } {
  const guestTenantId = localGuest && isDirectLocalPeer(req) ? LOCAL_PRIMARY_TENANT : undefined;
  const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true, guestTenantId });
  const userId = String(res.locals?.authSession?.account?.id ?? '').trim() || 'local';
  return { tenantId, userId };
}

/** What a viewer may see of a proposal: the full card for an operator, a redacted stub for anyone else. */
export function viewProposal(p: ActionProposal, viewer: Principal): Record<string, unknown> {
  if (viewer.kind === 'operator_typed') return { ...p };
  return {
    // No conversationId: it would tell a local program which conversation the owner is speaking in.
    proposalId: p.proposalId, origin: p.origin, riskTier: p.riskTier,
    status: p.status, createdAt: p.createdAt, expiresAt: p.expiresAt, redacted: true,
  };
}

function viewEvent(event: ControlEvent, viewer: Principal): ControlEvent {
  if (viewer.kind === 'operator_typed') return event;
  // The CRM bots' asks name belts, batches and stock: anyone but the operator sees how many, nothing more.
  if (event.type === 'bot_orders.asks') return { ...event, data: { count: Array.isArray(event.data?.asks) ? event.data.asks.length : 0, redacted: true } };
  // A studio project's title and phase are the owner's business: anyone else sees only whether work is running.
  if ((event.type as string) === 'studio_project.changed') return { ...event, data: { active: Number(event.data?.active ?? 0), redacted: true } };
  // A key handoff is the owner's to finish at the owner console: anyone else learns only that one exists.
  if ((event.type as string) === 'key_handoff.console') return { ...event, data: { redacted: true } };
  const data: Record<string, unknown> = { ...event.data };
  if (data.proposal && typeof data.proposal === 'object') data.proposal = viewProposal(data.proposal as ActionProposal, viewer);
  delete data.approvalId;
  return { ...event, data };
}

function sendError(res: Response, error: unknown): Response | undefined {
  if (sendTenantAccessDenied(res, error)) return undefined;
  return res.status(500).json({ ok: false, error: 'control_surface_error', message: error instanceof Error ? error.message.slice(0, 200) : 'error' });
}

export function createControlSurfaceRouter(opts: { heartbeatMs?: number } = {}): Router {
  const router = Router();
  const heartbeatMs = opts.heartbeatMs ?? CONTROL_SSE_HEARTBEAT_MS;

  router.get('/status', (req, res) => {
    try {
      const s = services(); if (!s) return unavailable(res);
      const ids = bind(req, res, true);
      const principal = s.verifier.fromHttpRequest(req, ids);
      const pending = s.broker.pending(ids.tenantId);
      return res.json({ ok: true, data: {
        contract: CONTROL_SURFACE_CONTRACT_VERSION,
        armed: s.broker.isArmed(ids.tenantId),
        enforced: principalEnforced(),
        guardActive: localGuardActive(),
        pendingCount: pending.length,
        principal: { kind: principal.kind, reason: principal.reason },
      } });
    } catch (error) { return sendError(res, error); }
  });

  router.get('/proposals', (req, res) => {
    try {
      const s = services(); if (!s) return unavailable(res);
      const ids = bind(req, res);
      const principal = s.verifier.fromHttpRequest(req, ids);
      // Only an operator may filter by conversation: for anyone else the filter would be an oracle that
      // confirms a guessed conversationId (the redacted stub omits it for the same reason).
      const conversationId = principal.kind === 'operator_typed' && typeof req.query.conversationId === 'string' && req.query.conversationId.trim() ? req.query.conversationId.trim() : null;
      const list = s.broker.pending(ids.tenantId).filter((p) => (conversationId ? p.conversationId === conversationId : true));
      return res.json({ ok: true, data: { armed: s.broker.isArmed(ids.tenantId), proposals: list.map((p) => viewProposal(p, principal)) } });
    } catch (error) { return sendError(res, error); }
  });

  router.get('/events', (req, res) => {
    let ids: { tenantId: string; userId: string };
    const s = services(); if (!s) return unavailable(res);
    try { ids = bind(req, res); } catch (error) { return sendError(res, error); }
    const viewer = s.verifier.fromHttpRequest(req, ids);
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    const write = (frame: string) => { try { res.write(frame); } catch { /* the close handler cleans up */ } };
    // Snapshot first, so a card that connects mid-proposal is not blank until the next event.
    // studioActive: how many background studio projects are running, so a client that connects mid-project (Sol
    // Ghost after a restart) shows the work at once instead of waiting for the next change. A count only.
    write(`event: snapshot\ndata: ${JSON.stringify({ tenantId: ids.tenantId, armed: s.broker.isArmed(ids.tenantId), proposals: s.broker.pending(ids.tenantId).map((p) => viewProposal(p, viewer)), studioActive: activeStudioProjects(ids.tenantId).length })}\n\n`);
    const unsubscribe = s.events.observeSources(ids.tenantId, (event) => {
      if (event.tenantId !== ids.tenantId) return; // belt and braces: the bus is already tenant-scoped
      write(`event: ${event.type}\ndata: ${JSON.stringify(viewEvent(event, viewer))}\n\n`);
    });
    const heartbeat = setInterval(() => write(`: heartbeat ${Date.now()}\n\n`), heartbeatMs);
    (heartbeat as { unref?: () => void }).unref?.();
    req.on('close', () => { clearInterval(heartbeat); unsubscribe(); });
    return undefined;
  });

  router.post('/proposals/:id/confirm', async (req, res) => {
    try {
      const s = services(); if (!s) return unavailable(res);
      const ids = bind(req, res);
      const principal = s.verifier.fromHttpRequest(req, ids);
      if (principal.kind !== 'operator_typed') return res.status(403).json({ ok: false, error: 'operator_principal_required', principal: principal.kind });
      const typedChallenge = typeof req.body?.typedChallenge === 'string' ? req.body.typedChallenge : undefined;
      const result = await s.broker.confirmById({ tenantId: ids.tenantId, proposalId: String(req.params.id ?? ''), principal, typedChallenge });
      const status = result.outcome === 'CONFIRMED' ? 200
        : result.outcome === 'NEEDS_OWNER' ? 403
          : result.outcome === 'AUDIT_UNAVAILABLE' ? 503
            : result.outcome === 'NO_PENDING' ? 404 : 409;
      return res.status(status).json({ ok: result.outcome === 'CONFIRMED', data: result });
    } catch (error) { return sendError(res, error); }
  });

  router.post('/proposals/:id/cancel', async (req, res) => {
    try {
      const s = services(); if (!s) return unavailable(res);
      const ids = bind(req, res, true);
      const principal = s.verifier.fromHttpRequest(req, ids);
      const cancelled = await s.broker.cancel({ tenantId: ids.tenantId, proposalId: String(req.params.id ?? ''), principal, reason: 'ui_cancel' });
      return res.status(cancelled ? 200 : 404).json({ ok: cancelled, data: { cancelled, spoken: cancelled ? 'Cancelled. Nothing was changed.' : 'There was nothing pending with that id.' } });
    } catch (error) { return sendError(res, error); }
  });

  router.post('/disarm', (req, res) => {
    try {
      const s = services(); if (!s) return unavailable(res);
      const ids = bind(req, res, true);
      const principal = s.verifier.fromHttpRequest(req, ids);
      const reason = typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim().slice(0, 80) : 'ui_disarm';
      const out = s.broker.setArmed({ tenantId: ids.tenantId, armed: false, principal, reason });
      return res.json({ ok: out.ok, data: { armed: s.broker.isArmed(ids.tenantId), spoken: out.spoken } });
    } catch (error) { return sendError(res, error); }
  });

  router.post('/arm', (req, res) => {
    try {
      const s = services(); if (!s) return unavailable(res);
      const ids = bind(req, res);
      const principal = s.verifier.fromHttpRequest(req, ids);
      if (principal.kind !== 'operator_typed') return res.status(403).json({ ok: false, error: 'operator_principal_required', principal: principal.kind });
      const out = s.broker.setArmed({ tenantId: ids.tenantId, armed: true, principal, reason: 'ui_arm' });
      return res.status(out.ok ? 200 : 403).json({ ok: out.ok, data: { armed: s.broker.isArmed(ids.tenantId), spoken: out.spoken } });
    } catch (error) { return sendError(res, error); }
  });

  return router;
}

export const controlSurfaceRouter = createControlSurfaceRouter();
