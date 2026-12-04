// KINGMAKER APPROVER routes (runtime/kingmaker-approver.ts). Mounted ROOT-only.
//
//   GET  /status       the loop's state (no token, no item data)
//   GET  /events       SSE: `approver.snapshot` (recent problem alerts) on connect, then one `approver.alert` per problem
//   POST /enable       OWNER CONSOLE ONLY (headless launch nonce, re-checked here): turn approvals on / clear the kill switch
//   POST /pause        the kill switch: halts the loop at once (any owner session; stopping is always safe)
//   POST /seats/stop   Kingmaker is stopping: undock Seeker, stop the timers
//   GET  /dms/status   the inbound DM bridge (runtime/crm-dm-bridge.ts): on/paused, scope (all | business)
//   POST /dms/enable   OWNER CONSOLE ONLY: turn DM forwarding on / clear its pause
//   POST /dms/pause    pause DM forwarding at once (any owner session)
//   POST /owner-alert/unanswered-text   OWNER CONSOLE ONLY: Kingmaker's text watch flags the CRM that a text waits
//                      unanswered ({ from_name, contact_id?, received_at, channel }); the CRM alerts the owner only
//
// Nothing here takes a token, an item id, a cap or a setting.
import { Router, type Request, type Response } from 'express';
import { isHeadlessOwnerConsoleRequest } from '../runtime/headless-owner-console.js';
import { FORWARDING_PAUSED_LINE, dmBridgeStatus, enableDmForwarding, pauseDmForwarding, stopDmBridge } from '../runtime/crm-dm-bridge.js';
import { raiseUnansweredTextAlert } from '../runtime/owner-unanswered-text.js';
import { STOPPED_LINE, approverStatus, enableApprovals, onApproverAlert, pauseApprovals, recentApproverAlerts, stopKingmakerSeats } from '../runtime/kingmaker-approver.js';

export const kingmakerApproverRouter = Router();

kingmakerApproverRouter.get('/status', (_req, res) => { res.json({ ok: true, data: approverStatus() }); });

kingmakerApproverRouter.get('/events', (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  let closed = false;
  const send = (event: string, data: unknown) => { if (!closed && !res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  send('approver.snapshot', { alerts: recentApproverAlerts(20), status: approverStatus() });
  const off = onApproverAlert((alert) => send('approver.alert', alert));
  const keepAlive = setInterval(() => { if (!closed) res.write(': keep-alive\n\n'); }, 25_000);
  const cleanup = () => { if (closed) return; closed = true; off(); clearInterval(keepAlive); };
  req.on('close', cleanup); res.on('close', cleanup); res.on('error', cleanup);
});

kingmakerApproverRouter.post('/enable', (req, res) => {
  // Turning approvals ON is the owner's own act at the console — never a voice turn, a page, or another session.
  if (!isHeadlessOwnerConsoleRequest(req)) return res.status(403).json({ ok: false, error: 'APPROVER_ENABLE_CONSOLE_ONLY' });
  try {
    const state = enableApprovals('owner-console');
    return res.json({ ok: true, data: { ...approverStatus(), enabledAt: state.ownerEnabledAt } });
  } catch {
    return res.status(500).json({ ok: false, error: 'APPROVER_ENABLE_FAILED' });
  }
});

kingmakerApproverRouter.post('/pause', (req, res) => {
  const via = typeof req.body?.via === 'string' && /^[a-z-]{2,20}$/.test(req.body.via) ? req.body.via : 'console';
  pauseApprovals(via);
  res.json({ ok: true, data: { ...approverStatus(), spoken: STOPPED_LINE } });
});

kingmakerApproverRouter.post('/seats/stop', async (_req, res) => {
  await stopKingmakerSeats();
  stopDmBridge();
  res.json({ ok: true, data: approverStatus() });
});

kingmakerApproverRouter.get('/dms/status', (_req, res) => { res.json({ ok: true, data: dmBridgeStatus() }); });

kingmakerApproverRouter.post('/dms/enable', (req, res) => {
  if (!isHeadlessOwnerConsoleRequest(req)) return res.status(403).json({ ok: false, error: 'DM_FORWARD_ENABLE_CONSOLE_ONLY' });
  try { enableDmForwarding(); return res.json({ ok: true, data: dmBridgeStatus() }); } catch { return res.status(500).json({ ok: false, error: 'DM_FORWARD_ENABLE_FAILED' }); }
});

kingmakerApproverRouter.post('/dms/pause', (req, res) => {
  const via = typeof req.body?.via === 'string' && /^[a-z-]{2,20}$/.test(req.body.via) ? req.body.via : 'console';
  pauseDmForwarding(via);
  res.json({ ok: true, data: { ...dmBridgeStatus(), spoken: FORWARDING_PAUSED_LINE } });
});

kingmakerApproverRouter.post('/owner-alert/unanswered-text', async (req, res) => {
  // Only Kingmaker's own console process (the text watch inside it) may flag the CRM; never a page or a voice turn.
  if (!isHeadlessOwnerConsoleRequest(req)) return res.status(403).json({ ok: false, error: 'OWNER_ALERT_CONSOLE_ONLY' });
  const r = await raiseUnansweredTextAlert(req.body);
  if (!r.ok) return res.status(r.status).json({ ok: false, error: r.error });
  return res.json({ ok: true, data: r });
});
