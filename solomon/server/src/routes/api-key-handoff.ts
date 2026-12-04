// /api/key-handoff — the operator makes an API key on the provider's own page;
// Solomon seals it without seeing it, then asks before connecting.
//
// Two audiences:
//   /shell/*   ONLY the Solomon desktop shell (Electron main). It proves it is the
//              shell this backend was launched by with the per-launch
//              SOLOMON_KEY_HANDOFF_TOKEN it put in our environment. Unset token →
//              every shell route is closed (fail-closed; no dev bypass). /shell/seal
//              is the one endpoint in Solomon that receives a handed-off key.
//   the rest   the operator's UI and voice: start / capture / confirm / decline /
//              cancel / status. ROOT, tenant-bound, and none of them accept or
//              return key material.

import express, { Router } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { requireRoles } from '../runtime/account-auth.js';
import { describeApiKeyHandoffProvider, listApiKeyHandoffProviders } from '../connectors/api-key-handoff-catalog.js';
import {
  activeKeyHandoff,
  cancelKeyHandoff,
  confirmKeyHandoffConnect,
  declineKeyHandoffConnect,
  describeKeyHandoff,
  desktopCaptureAvailable,
  getKeyHandoff,
  reportCaptureMiss,
  requestKeyCapture,
  sealCapturedKey,
  startKeyHandoff,
  subscribeKeyHandoffDirectives,
  type KeyHandoffDirective,
} from '../runtime/api-key-handoff.js';

export const apiKeyHandoffRouter = Router();

const SHELL_TOKEN_HEADER = 'x-solomon-key-handoff-token';

/** Errors are fixed codes; a thrown message never carries request data back out. */
function fail(res: express.Response, error: unknown, status = 400) {
  const message = error instanceof Error ? error.message : 'KEY_HANDOFF_FAILED';
  res.status(status).json({ ok: false, error: message.slice(0, 160) });
}

function shellTokenValid(req: express.Request): boolean {
  const expected = (process.env.SOLOMON_KEY_HANDOFF_TOKEN ?? '').trim();
  const presented = String(req.header(SHELL_TOKEN_HEADER) ?? '').trim();
  if (expected.length < 32 || presented.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(presented), Buffer.from(expected));
}

const requireShell: express.RequestHandler = (req, res, next) => {
  if (!shellTokenValid(req)) return res.status(403).json({ ok: false, error: 'KEY_HANDOFF_SHELL_ONLY' });
  next();
};

// --- shell routes (before the tenant binding: a directive names its own tenant) ---

apiKeyHandoffRouter.get('/shell/directives', requireShell, (req, res) => {
  res.status(200).set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  res.write(': key-handoff directives\n\n');
  const send = (directive: KeyHandoffDirective) => { res.write(`event: directive\ndata: ${JSON.stringify(directive)}\n\n`); };
  const unsubscribe = subscribeKeyHandoffDirectives(send);
  const heartbeat = setInterval(() => { res.write(': hb\n\n'); }, 20_000);
  heartbeat.unref?.();
  req.on('close', () => { clearInterval(heartbeat); unsubscribe(); });
});

apiKeyHandoffRouter.post('/shell/seal', requireShell, (req, res) => {
  try {
    const tenantId = String(req.body?.tenantId ?? '').trim();
    const handoffId = String(req.body?.handoffId ?? '').trim();
    const secret = typeof req.body?.secret === 'string' ? req.body.secret : '';
    if (!tenantId || !handoffId || !secret) throw new Error('KEY_HANDOFF_SEAL_INPUT_INVALID');
    const { handoff, fingerprint } = sealCapturedKey({ tenantId, handoffId, secret });
    res.json({ ok: true, data: { handoffId: handoff.id, provider: handoff.provider, state: handoff.state, fingerprint, spoken: handoff.spoken, clearTextReturned: false } });
  } catch (error) { fail(res, error); }
});

apiKeyHandoffRouter.post('/shell/miss', requireShell, (req, res) => {
  try {
    const reason = req.body?.reason === 'CLIPBOARD_EMPTY' ? 'CLIPBOARD_EMPTY' : 'CLIPBOARD_NOT_A_KEY';
    const handoff = reportCaptureMiss({ tenantId: String(req.body?.tenantId ?? ''), handoffId: String(req.body?.handoffId ?? ''), reason });
    res.json({ ok: true, data: { handoffId: handoff.id, state: handoff.state, spoken: handoff.spoken } });
  } catch (error) { fail(res, error); }
});

// --- operator routes ------------------------------------------------------------

apiKeyHandoffRouter.use((req, res, next) => {
  try {
    const bound = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    for (const requested of [req.header('x-tenant-id'), req.query.tenantId, req.body?.tenantId]) {
      if (requested !== undefined && String(requested).trim() !== bound) {
        return res.status(403).json({ ok: false, error: 'TENANT_ACCESS_DENIED' });
      }
    }
    res.locals.keyHandoffTenantId = bound;
    next();
  } catch (error) { if (!sendTenantAccessDenied(res, error)) next(error); }
});

const tenant = (res: express.Response): string => String(res.locals.keyHandoffTenantId ?? '');

// The operator routes never take a key. A body that carries one is refused
// outright, so a mis-wired UI cannot turn a status call into a leak path.
const refuseKeyMaterial: express.RequestHandler = (req, res, next) => {
  if (req.body && typeof req.body === 'object' && ('secret' in req.body || 'key' in req.body || 'token' in req.body)) {
    return res.status(400).json({ ok: false, error: 'KEY_MATERIAL_NOT_ACCEPTED_HERE' });
  }
  next();
};
apiKeyHandoffRouter.use(refuseKeyMaterial);

apiKeyHandoffRouter.get('/providers', (_req, res) => {
  res.json({ ok: true, data: { desktopCaptureAvailable: desktopCaptureAvailable(), providers: listApiKeyHandoffProviders().map(describeApiKeyHandoffProvider) } });
});

apiKeyHandoffRouter.get('/active', (_req, res) => {
  const handoff = activeKeyHandoff(tenant(res));
  res.json({ ok: true, data: handoff ? describeKeyHandoff(handoff) : null });
});

apiKeyHandoffRouter.get('/:id', (req, res) => {
  try { res.json({ ok: true, data: describeKeyHandoff(getKeyHandoff(tenant(res), req.params.id)) }); } catch (error) { fail(res, error, 404); }
});

apiKeyHandoffRouter.post('/start', requireRoles(['ROOT']), (req, res) => {
  const result = startKeyHandoff({ tenantId: tenant(res), provider: String(req.body?.provider ?? ''), conversationId: typeof req.body?.conversationId === 'string' ? req.body.conversationId : null });
  if (!result.ok) return res.status(result.reason === 'UNKNOWN_PROVIDER' ? 400 : 409).json({ ok: false, error: result.reason, spoken: result.spoken });
  res.json({ ok: true, data: describeKeyHandoff(result.handoff) });
});

apiKeyHandoffRouter.post('/:id/capture', requireRoles(['ROOT']), (req, res) => {
  try { res.json({ ok: true, data: describeKeyHandoff(requestKeyCapture({ tenantId: tenant(res), handoffId: req.params.id })) }); } catch (error) { fail(res, error, 409); }
});

apiKeyHandoffRouter.post('/:id/confirm', requireRoles(['ROOT']), async (req, res) => {
  try {
    const handoff = await confirmKeyHandoffConnect({ tenantId: tenant(res), handoffId: req.params.id, operatorConfirmed: req.body?.operatorConfirmed === true });
    res.json({ ok: true, data: describeKeyHandoff(handoff) });
  } catch (error) { fail(res, error, 409); }
});

apiKeyHandoffRouter.post('/:id/decline', requireRoles(['ROOT']), (req, res) => {
  try { res.json({ ok: true, data: describeKeyHandoff(declineKeyHandoffConnect({ tenantId: tenant(res), handoffId: req.params.id })) }); } catch (error) { fail(res, error, 409); }
});

apiKeyHandoffRouter.post('/:id/cancel', requireRoles(['ROOT']), (req, res) => {
  try { res.json({ ok: true, data: describeKeyHandoff(cancelKeyHandoff({ tenantId: tenant(res), handoffId: req.params.id })) }); } catch (error) { fail(res, error, 409); }
});

export const API_KEY_HANDOFF_ROUTE = '/api/key-handoff';
