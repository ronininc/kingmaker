import { Router } from 'express';
import { observePublicPage, playwrightBrowserStatus } from '../runtime/playwright-browser-runtime.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import { getAuthenticatedSession } from '../runtime/account-auth.js';

export const browserRuntimeRouter = Router();

browserRuntimeRouter.get('/status', (_req, res) => res.json(playwrightBrowserStatus()));
browserRuntimeRouter.post('/observe', async (req, res) => {
  if (req.body?.approved !== true || req.body?.operatorApproved !== true) {
    res.status(403).json({ ok: false, state: 'CONFIRMATION_REQUIRED', reason: 'Opening a live public page requires explicit operator approval.' }); return;
  }
  try {
    const tenantId = requireBoundTenantIdFromRequest(req, res, {
      includeBody: true,
      includeQuery: true,
      guestTenantId: LOCAL_PRIMARY_TENANT,
    });
    const session = (() => {
      try { return getAuthenticatedSession(res); } catch { return null; }
    })();
    const result = await observePublicPage({
      url: req.body?.url,
      tenantId,
      userId: session?.account.id ?? 'local-device-guest',
      timeoutMs: req.body?.timeoutMs,
    });
    res.status(result.ok ? 200 : 409).json(result);
  } catch (error) {
    if (sendTenantAccessDenied(res, error)) return;
    res.status(400).json({ ok: false, state: 'BLOCKED', reason: (error as Error).message });
  }
});
