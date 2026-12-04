import { Router } from 'express';
import { authSessionMiddleware, requireRoles, getAuthenticatedSession } from '../runtime/account-auth.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { googleBrowserHeartbeat, googleBrowserStatus, googleBrowserStatusDeadline, onGoogleBrowserStatusChanged, claimGoogleBrowserJob, finishGoogleBrowserJob, readGoogleBrowserPages, waitForGoogleBrowserWork } from '../runtime/google-browser-bridge.js';
import { browserBrainHeartbeat, claimBrowserBrainJob, finishBrowserBrainJob } from '../runtime/browser-brain-bridge.js';
import { browserWebHeartbeat, claimBrowserWebJob, finishBrowserWebJob } from '../runtime/browser-web-bridge.js';
import { isDirectLocalPeer } from '../runtime/local-peer.js';
import { observeStatus } from '../runtime/observed-status-source.js';
import { streamAuthorizedSnapshots } from '../runtime/authorized-snapshot-stream.js';

export const googleBrowserBridgeRouter = Router();
googleBrowserBridgeRouter.use(authSessionMiddleware, requireRoles(['ROOT']));
googleBrowserBridgeRouter.use((req, res, next) => {
  // The bridge is local-only. Origin is checked independently of loopback owner
  // auth, preventing another web page from asking the extension to read an inbox.
  const peer = req.socket.remoteAddress;
  const origin = req.get('origin');
  const host = req.get('host');
  if (!isDirectLocalPeer(req) || !['127.0.0.1:3001', 'localhost:3001'].includes(host ?? '') || (origin && !['http://127.0.0.1:3001', 'http://localhost:3001'].includes(origin))) {
    res.status(403).json({ ok: false, error: 'LOCAL_ORIGIN_REQUIRED' }); return;
  }
  if (req.method !== 'GET' && !req.is('application/json')) { res.status(415).json({ ok: false }); return; }
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
    for (const value of [req.body?.tenantId, req.query.tenantId, req.get('x-tenant-id')]) if (value && value !== tenantId) throw new Error('TENANT_ACCESS_DENIED');
    res.locals.bridgeTenantId = tenantId;
    next();
  } catch (e) { if (!sendTenantAccessDenied(res, e)) res.status(400).json({ ok: false }); }
});
googleBrowserBridgeRouter.get('/status', (_req, res) => res.json(googleBrowserStatus(res.locals.bridgeTenantId)));
googleBrowserBridgeRouter.get('/events', async (_req, res) => {
  const tenantId = res.locals.bridgeTenantId as string;
  const source = observeStatus({
    build: async () => ({ snapshot: { tenantId, connected: googleBrowserStatus(tenantId).connected }, deadline: googleBrowserStatusDeadline(tenantId) }),
    subscribe: (changed) => onGoogleBrowserStatusChanged((owner) => { if (owner === tenantId) changed(); }),
    signature: (value) => JSON.stringify(value.snapshot),
    deadline: (value) => value.deadline,
  });
  const close = () => source.close();
  res.on('close', close); res.on('finish', close); res.on('error', close);
  try {
    await source.ready;
    if (res.destroyed || res.writableEnded) { close(); return; }
    streamAuthorizedSnapshots(res, tenantId, { event: 'browser.snapshot', requiredRole: 'ROOT',
      snapshot: () => source.snapshot().snapshot,
      subscribe: (changed) => source.subscribe(changed, () => res.end()),
    });
  } catch {
    close();
    if (res.headersSent) res.end();
    else res.status(503).json({ ok: false, error: 'BROWSER_STATUS_UNAVAILABLE' });
  }
});
// `waitMs` (optional, ≤25 s): hold the poll until work is queued (long-poll). Omitted = answer at once, the
// behavior older connectors rely on. `longPoll: true` in the reply tells a new connector the server holds
// polls, so it can re-poll immediately instead of on a timer.
googleBrowserBridgeRouter.post('/poll', async (req, res) => {
  const tenantId = res.locals.bridgeTenantId as string;
  const heartbeat = () => {
    googleBrowserHeartbeat(tenantId, String(req.body.account ?? ''), req.body.version);
    if (req.body.helpers !== undefined) browserBrainHeartbeat(tenantId, req.body.helpers);
    // A connector that can read web pages says so (extension + native host both declare 'web-read'); an older
    // one sends nothing and is never handed a web job.
    browserWebHeartbeat(tenantId, req.body.capabilities);
  };
  const claim = () => {
    const busy = req.body.busy === true;
    const job = busy ? null : claimGoogleBrowserJob(tenantId);
    const webJob = job || busy || !Array.isArray(req.body.capabilities) || !req.body.capabilities.includes('web-read') ? null : claimBrowserWebJob(tenantId);
    const brainJob = job || webJob || busy || req.body.helpers === undefined ? null : claimBrowserBrainJob(tenantId);
    return { job, brainJob, ...(webJob ? { webJob } : {}) };
  };
  try {
    heartbeat();
    let claimed = claim();
    const waitMs = req.body.busy === true ? 0 : Number(req.body.waitMs) || 0;
    if (!claimed.job && !claimed.brainJob && !claimed.webJob && waitMs > 0) {
      const gone = new AbortController();
      const onClose = () => gone.abort();
      res.once('close', onClose);
      const why = await waitForGoogleBrowserWork(tenantId, waitMs, gone.signal);
      res.off('close', onClose);
      // The connector went away while held: claim nothing, so a job is never handed to a closed socket.
      if (why === 'aborted' || res.writableEnded || req.destroyed) return;
      heartbeat();
      claimed = claim();
    }
    res.json({ ok: true, ...claimed, longPoll: true });
  } catch { if (!res.headersSent) res.status(400).json({ ok: false, error: 'INVALID_BRIDGE_ACCOUNT' }); }
});
googleBrowserBridgeRouter.post('/brain-result/:id', (req, res) => {
  try { finishBrowserBrainJob(res.locals.bridgeTenantId, String(req.params.id), req.body.result); res.json({ ok: true }); }
  catch { res.status(409).json({ ok: false, error: 'INVALID_OR_EXPIRED_HELPER_RESULT' }); }
});
googleBrowserBridgeRouter.post('/web-result/:id', (req, res) => {
  try { finishBrowserWebJob(res.locals.bridgeTenantId, String(req.params.id), req.body.page); res.json({ ok: true }); }
  catch { res.status(409).json({ ok: false, error: 'INVALID_OR_EXPIRED_WEB_RESULT' }); }
});
googleBrowserBridgeRouter.post('/result/:id', (req, res) => {
  try { finishGoogleBrowserJob(res.locals.bridgeTenantId, String(req.params.id), req.body.pages); res.json({ ok: true }); }
  catch { res.status(409).json({ ok: false, error: 'INVALID_OR_EXPIRED_RESULT' }); }
});
googleBrowserBridgeRouter.post('/read', async (req, res) => {
  const services = req.body.services ?? ['gmail', 'drive', 'calendar'];
  if (!Array.isArray(services) || !services.length || services.length > 3 || new Set(services).size !== services.length || services.some(s => !['gmail', 'drive', 'calendar'].includes(s)) || (req.body.query != null && typeof req.body.query !== 'string')) { res.status(400).json({ ok: false }); return; }
  try { res.json(await readGoogleBrowserPages(res.locals.bridgeTenantId, getAuthenticatedSession(res).account.id, { services, query: String(req.body.query ?? '').slice(0,200) })); }
  catch { res.status(500).json({ ok: false, error: 'BROWSER_READ_FAILED' }); }
});
