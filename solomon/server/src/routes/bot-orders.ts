// /api/bot-orders — the operator's read of the CRM bots' open word-asks (ROOT only; mounted behind authSessionMiddleware).
//
//   GET  /             the board: open asks (what each is waiting for and the words that answer it), the starved
//                      belts' needs, and the pass's unclaimed spoken line. Live changes ride the control event stream
//                      ('bot_orders.asks' on /api/control/events), so the dock reads this once on connect; nothing polls.
//   POST /announced    {id} → claims the pass's one spoken line, so exactly one window says it, once.
// Answering an ask is never done here: the owner says it ("approve them", "start wholesale"), the turn proposes it
// with a read-back, and his "yes, go ahead" runs it (solomon-bot-orders.ts).
import { Router, type Request, type Response } from 'express';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { botOrdersAskTenant, botOrdersBoard, claimBotOrdersAnnouncement, botOrdersOffReason } from '../runtime/solomon-bot-orders.js';

export const botOrdersRouter = Router();

const ANNOUNCE_ID = /^bo_[a-z0-9]{1,16}_[0-9a-f]{1,16}$/;

botOrdersRouter.get('/', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeQuery: true });
    const off = botOrdersOffReason();
    // The asks belong to the operator's tenant (every worked CRM is the operator's own); anyone else sees none.
    const board = tenantId === botOrdersAskTenant() ? botOrdersBoard() : { enabled: !off, asks: [], info: [], announce: null, at: new Date().toISOString() };
    res.json({ ok: true, data: { ...board, enabled: !off, off } });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    res.status(500).json({ ok: false, error: 'BOT_ORDERS_UNAVAILABLE' });
  }
});

botOrdersRouter.post('/announced', (req: Request, res: Response) => {
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    const id = String(req.body?.id ?? '');
    if (!ANNOUNCE_ID.test(id)) return res.status(400).json({ ok: false, error: 'INVALID_ANNOUNCEMENT' });
    const line = tenantId === botOrdersAskTenant() ? claimBotOrdersAnnouncement(id) : null;
    return res.json({ ok: true, data: { claimed: line !== null, line } });
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    return res.status(500).json({ ok: false, error: 'BOT_ORDERS_ANNOUNCE_FAILED' });
  }
});
