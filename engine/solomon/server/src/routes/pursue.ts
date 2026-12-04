import { Router, type NextFunction, type Request, type Response } from 'express';
import { planPursuit, recordPursuitOutcome, type WinConditionType } from '../runtime/win-condition-engine.js';
import { conductPursuit, proposePursuit } from '../runtime/pursuit-conductor.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { CS_KEYS, getControlService, type ActionBroker, type PrincipalVerifier } from '../runtime/control-surface/contracts.js';

// THE ONE AGNOSTIC ENTRYPOINT — frame any goal as a win condition (type · honest confidence + gate ·
// decomposed hops · a render route for a 3D goal), then learn from the outcome.
//
// AUTHORITY (WP1): ROOT/OPERATOR accounts only; the tenant and user are the SESSION's (a body tenant that
// differs → 403); and execution never runs a batch. With execute:true every READY hop is proposed through the
// control-surface broker (origin 'pursue') and runs only after its own confirmation — the 'pursue'
// continuation runs exactly that hop and proposes the next. No broker → 503 (fail closed).
export const pursueRouter = Router();

const PURSUE_ROLES = new Set(['ROOT', 'OPERATOR']);

pursueRouter.use((_req: Request, res: Response, next: NextFunction) => {
  const role = String(res.locals?.authSession?.account?.role ?? '');
  if (!PURSUE_ROLES.has(role)) {
    return res.status(403).json({ ok: false, error: 'forbidden', message: 'Pursuits are available to ROOT and OPERATOR accounts only.' });
  }
  return next();
});

/** The session-bound tenant and user; a body/query/header tenant that differs throws TENANT_ACCESS_DENIED. */
function bound(req: Request, res: Response): { tenantId: string; userId: string } {
  const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
  const userId = String(res.locals?.authSession?.account?.id ?? '').trim();
  return { tenantId, userId };
}

/** Plan the pursuit of a goal. Returns the win condition, honest confidence, gate, hops, and render route. */
pursueRouter.post('/', (req: Request, res: Response) => {
  try { bound(req, res); } catch (error) { if (sendTenantAccessDenied(res, error)) return undefined; throw error; }
  const goal = typeof req.body?.goal === 'string' ? req.body.goal.trim() : '';
  if (!goal || goal.length > 2000) return res.status(400).json({ ok: false, error: 'goal_required' });
  return res.json({ ok: true, data: planPursuit(goal) });
});

/** Conduct a pursuit through the "one orchestra" front door. Plan-only by DEFAULT: frame → gate → decompose,
 *  no engine runs. With `execute: true` the next READY hop is PROPOSED through the broker (202) — nothing
 *  executes until that proposal is confirmed (voice or the on-screen Confirm), and then only that hop. */
pursueRouter.post('/conduct', async (req: Request, res: Response, next) => {
  try {
    const ids = bound(req, res);
    const goal = typeof req.body?.goal === 'string' ? req.body.goal.trim() : '';
    if (!goal || goal.length > 2000) return res.status(400).json({ ok: false, error: 'goal_required' });
    if (req.body?.execute !== true) {
      return res.json({ ok: true, data: await conductPursuit(goal) });
    }
    const conversationId = typeof req.body?.conversationId === 'string' ? req.body.conversationId.trim() : '';
    if (!ids.userId || !conversationId || conversationId.length > 200) return res.status(400).json({ ok: false, error: 'execute_requires_context' });
    const broker = getControlService<ActionBroker>(CS_KEYS.broker);
    const verifier = getControlService<PrincipalVerifier>(CS_KEYS.principal);
    if (!broker || !verifier) return res.status(503).json({ ok: false, error: 'authority_unavailable', message: 'The control authority is not running, so nothing is executed.' });
    const principal = verifier.fromHttpRequest(req, ids);
    const result = await proposePursuit({ goal, tenantId: ids.tenantId, userId: ids.userId, conversationId, principal, broker });
    const status = result.phase === 'PROPOSED' ? 202 : result.phase === 'NEEDS_OWNER' ? 403 : result.phase === 'REFUSED' ? 409 : 200;
    return res.status(status).json({ ok: status < 400, data: result });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return undefined;
    next(error);
  }
});

/** Record a real outcome for a win-condition TYPE so confidence learns from the track record (never above the ceiling). */
pursueRouter.post('/outcome', (req: Request, res: Response) => {
  try { bound(req, res); } catch (error) { if (sendTenantAccessDenied(res, error)) return undefined; throw error; }
  const type = req.body?.type as WinConditionType;
  if (!['BUILDABLE', 'ADVERSARIAL', 'MIXED'].includes(type)) return res.status(400).json({ ok: false, error: 'invalid_type' });
  recordPursuitOutcome(type, req.body?.won === true);
  return res.json({ ok: true });
});
