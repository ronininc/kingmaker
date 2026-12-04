// /api/key-handoff — the operator makes an API key on the provider's own page;
// Solomon seals it without seeing it, then asks before connecting.
//
// Two audiences:
//   /shell/*   ONLY the Solomon desktop shell (Electron main). It proves it is the
//              shell this backend was launched by with the per-launch
//              SOLOMON_KEY_HANDOFF_TOKEN it put in our environment. Unset token →
//              every shell route is closed (fail-closed; no dev bypass). /shell/seal
//              is the window's one endpoint that receives a handed-off key.
//   /console/seal  ONLY the headless owner console (SOLOMON_HEADLESS=1 + this
//              launch's owner nonce from a direct local peer, re-checked here): the
//              key the owner pasted at the console's hidden prompt. Closed in the
//              window app, which has the shell.
//   /console/import  ONLY the headless owner console, the same check: API keys Sol
//              Ghost found on this Mac (on the owner's yes) or the owner pasted into
//              its hidden paste box, sealed in the vault in one receipted write
//              (runtime/device-key-import.ts), optionally proven by a read-only probe.
//   /free-tier   the free-tier API catalog (where to get a key Solomon's lanes use)
//              and which of them already have one. No key material.
//   the rest   the operator's UI and voice: start / capture / confirm / decline /
//              cancel / status. ROOT, tenant-bound, and none of them accept or
//              return key material.

import express, { Router } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { requireRoles } from '../runtime/account-auth.js';
import { isHeadlessOwnerConsoleRequest } from '../runtime/headless-owner-console.js';
import { describeApiKeyHandoffProvider, listApiKeyHandoffProviders } from '../connectors/api-key-handoff-catalog.js';
import { FREE_TIER_API_CATALOG, describeFreeTierApi } from '../connectors/free-tier-api-catalog.js';
import { deviceKeyStatus, importDeviceKeys, probeDeviceKey, type DeviceKeyInput } from '../runtime/device-key-import.js';
import {
  activeKeyHandoff,
  cancelKeyHandoff,
  confirmKeyHandoffConnect,
  consoleCaptureAvailable,
  declineKeyHandoffConnect,
  describeKeyHandoff,
  desktopCaptureAvailable,
  getKeyHandoff,
  reportCaptureMiss,
  requestKeyCapture,
  sealCapturedKey,
  sealConsoleKey,
  sealTerminalKey,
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

// The one-shot Terminal window Kingmaker opened for a CRM key (runtime/crm-key-connect.ts). Loopback only, no
// relay/forwarding headers; the handoff's one-time ticket is the proof. Fixed codes back; nothing about the value.
apiKeyHandoffRouter.post('/terminal/seal', async (req, res) => {
  const peer = String(req.socket?.remoteAddress ?? '');
  const loopback = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
  const relayed = ['x-forwarded-for', 'forwarded', 'x-real-ip', 'cf-connecting-ip'].some((h) => req.headers[h] !== undefined);
  if (!loopback || relayed) return res.status(403).json({ ok: false, error: 'KEY_HANDOFF_LOOPBACK_ONLY' });
  try {
    const handoffId = String(req.body?.handoffId ?? '').trim();
    const ticket = String(req.body?.ticket ?? '').trim();
    const secret = typeof req.body?.secret === 'string' ? req.body.secret.trim() : '';
    if (!handoffId || !ticket || !secret) throw new Error('KEY_HANDOFF_SEAL_INPUT_INVALID');
    const handoff = await sealTerminalKey({ handoffId, ticket, secret });
    res.json({ ok: true, data: { state: handoff.state, clearTextReturned: false } });
  } catch (error) {
    res.status(400).json({ ok: false, error: /^[A-Z][A-Z_]{2,60}$/.test(error instanceof Error ? error.message : '') ? (error as Error).message : 'KEY_HANDOFF_SEAL_FAILED' });
  }
});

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

// --- owner console (headless) ---------------------------------------------------------

// Re-checked here, not only at the mount: this route takes a key, so it never relies on another layer alone.
const requireOwnerConsole: express.RequestHandler = (req, res, next) => {
  if (!isHeadlessOwnerConsoleRequest(req)) return res.status(403).json({ ok: false, error: 'KEY_HANDOFF_CONSOLE_ONLY' });
  next();
};

/** Only fixed codes go back out: an unexpected error message never reaches the console (or a log) from here. */
function consoleSealError(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return /^[A-Z][A-Z_]{2,60}(?:: [A-Z_]{2,40})?$/.test(message) ? message : 'KEY_HANDOFF_SEAL_FAILED';
}

apiKeyHandoffRouter.post('/console/seal', requireOwnerConsole, requireRoles(['ROOT']), (req, res) => {
  try {
    const handoffId = String(req.body?.handoffId ?? '').trim();
    const secret = typeof req.body?.secret === 'string' ? req.body.secret.trim() : '';
    if (!handoffId || !secret) throw new Error('KEY_HANDOFF_SEAL_INPUT_INVALID');
    const { handoff } = sealConsoleKey({ tenantId: tenant(res), handoffId, secret });
    res.json({ ok: true, data: { ...describeKeyHandoff(handoff), clearTextReturned: false } });
  } catch (error) {
    res.status(400).json({ ok: false, error: consoleSealError(error) });
  }
});

// Keys found on this Mac or pasted into Sol Ghost's hidden paste box: one receipted vault write. Owner console only
// (re-checked here). Refusals are fixed codes; nothing about a value ever comes back.
apiKeyHandoffRouter.post('/console/import', requireOwnerConsole, requireRoles(['ROOT']), async (req, res) => {
  try {
    const keys = Array.isArray(req.body?.keys) ? (req.body.keys as DeviceKeyInput[]) : null;
    if (!keys || keys.length === 0) return res.status(400).json({ ok: false, error: 'KEYS_REQUIRED' });
    const result = importDeviceKeys({ tenantId: tenant(res), keys, actorId: 'owner-console' });
    const probes = req.body?.probe === true
      ? await Promise.all([...new Set(result.imported.map((i) => i.provider))].slice(0, 8).map((p) => probeDeviceKey(tenant(res), p)))
      : [];
    res.json({ ok: true, data: { ...result, probes } });
  } catch {
    res.status(400).json({ ok: false, error: 'DEVICE_KEY_IMPORT_FAILED' });
  }
});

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
  res.json({ ok: true, data: { desktopCaptureAvailable: desktopCaptureAvailable(), consoleCaptureAvailable: consoleCaptureAvailable(), providers: listApiKeyHandoffProviders().map(describeApiKeyHandoffProvider) } });
});

apiKeyHandoffRouter.get('/free-tier', requireRoles(['ROOT']), (_req, res) => {
  const status = new Map(deviceKeyStatus(tenant(res)).map((s) => [s.id, s]));
  res.json({ ok: true, data: { providers: FREE_TIER_API_CATALOG.map((p) => ({ ...describeFreeTierApi(p), stored: status.get(p.id)?.stored ?? false, storedIn: status.get(p.id)?.storedIn ?? null })) } });
});

apiKeyHandoffRouter.get('/active', (_req, res) => {
  const handoff = activeKeyHandoff(tenant(res));
  res.json({ ok: true, data: handoff ? describeKeyHandoff(handoff) : null });
});

apiKeyHandoffRouter.get('/:id', (req, res) => {
  try { res.json({ ok: true, data: describeKeyHandoff(getKeyHandoff(tenant(res), req.params.id)) }); } catch (error) { fail(res, error, 404); }
});

apiKeyHandoffRouter.post('/start', requireRoles(['ROOT']), (req, res) => {
  // A console that asks here runs the handoff itself, so it is not announced back to it as an event.
  const result = startKeyHandoff({ tenantId: tenant(res), provider: String(req.body?.provider ?? ''), conversationId: typeof req.body?.conversationId === 'string' ? req.body.conversationId : null, announceToConsole: false });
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
