// /api/live-web-control/shell/* — ONLY the Solomon desktop shell (Electron main) that launched this backend.
//
//   GET  /shell/requests  SSE: the live-web provider's requests flow down to the desktop. The response carries
//                         x-solomon-live-web-proof = HMAC(token, the desktop's challenge) so the desktop can tell
//                         its own backend from anything else that answers on the port.
//   POST /shell/result    the desktop's answer to one request id.
// Both need the per-launch SOLOMON_LIVE_WEB_CONTROL_TOKEN (timing-safe compare) AND a loopback peer. Unset
// token → closed (403). Nothing here decides or executes anything: the provider is reached only through the
// ToolGate (approval, effect model, audit). See server/src/runtime/live-web-control-bridge.ts.
import express, { Router } from 'express';
import {
  LIVE_WEB_CHALLENGE_HEADER, LIVE_WEB_PROOF_HEADER, LIVE_WEB_TOKEN_HEADER, isLoopbackPeer, liveWebControlBridge, liveWebShellProof,
  liveWebShellToken, liveWebShellTokenValid, type LiveWebControlBridge, type LiveWebRequest,
} from '../runtime/live-web-control-bridge.js';

export function createLiveWebControlRouter(opts: { bridge?: () => LiveWebControlBridge; env?: () => NodeJS.ProcessEnv } = {}): Router {
  const router = Router();
  const bridge = opts.bridge ?? liveWebControlBridge;
  const env = opts.env ?? (() => process.env);

  const requireShell: express.RequestHandler = (req, res, next) => {
    if (!isLoopbackPeer(req.socket?.remoteAddress)) return res.status(403).json({ ok: false, error: 'LIVE_WEB_SHELL_LOOPBACK_ONLY' });
    if (!liveWebShellTokenValid(req.header(LIVE_WEB_TOKEN_HEADER), env())) return res.status(403).json({ ok: false, error: 'LIVE_WEB_SHELL_ONLY' });
    next();
  };

  router.get('/shell/requests', requireShell, (req, res) => {
    const challenge = String(req.header(LIVE_WEB_CHALLENGE_HEADER) ?? '').trim();
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(challenge)) return res.status(400).json({ ok: false, error: 'LIVE_WEB_CHALLENGE_REQUIRED' });
    const token = liveWebShellToken(env())!;
    res.status(200).set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      [LIVE_WEB_PROOF_HEADER]: liveWebShellProof(token, challenge),
    });
    res.flushHeaders?.();
    res.write(': live-web control requests\n\n');
    const send = (request: LiveWebRequest) => { res.write(`event: request\ndata: ${JSON.stringify(request)}\n\n`); };
    const unsubscribe = bridge().subscribe(send);
    const heartbeat = setInterval(() => { res.write(': hb\n\n'); }, 20_000);
    heartbeat.unref?.();
    req.on('close', () => { clearInterval(heartbeat); unsubscribe(); });
  });

  router.post('/shell/result', requireShell, (req, res) => {
    const requestId = String(req.body?.requestId ?? '');
    if (!/^lwc_[0-9a-f]{24}$/.test(requestId)) return res.status(400).json({ ok: false, error: 'LIVE_WEB_REQUEST_ID_INVALID' });
    const accepted = bridge().resolve(requestId, req.body?.result);
    res.status(accepted ? 200 : 404).json({ ok: accepted });
  });

  return router;
}

export const liveWebControlRouter = createLiveWebControlRouter();
