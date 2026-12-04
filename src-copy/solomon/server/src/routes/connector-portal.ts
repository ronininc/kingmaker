import { Router, type Request, type Response } from 'express';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import {
  governedBrowserWriteStatus,
  loginPortalSessionState,
  listLoginPortalSessions,
  openLoginPortalSession,
  driveGovernedWrite,
} from '../runtime/governed-browser-write-runtime.js';
import { getPortalAdapter, listPortalProviders, LOGIN_PORTAL_ADAPTERS } from '../connectors/login-portal-registry.js';
import { probeChromeCookieCount, chromeSessionImportSupported } from '../runtime/chrome-session-import.js';

// ── ONE unified connector-portal surface. Every provider AND every store instance
// is opened, checked and written THROUGH THE SAME governed login-portal runtime —
// built together, functioning together. Opens are NON-BLOCKING and a store is
// keyed by its account (domain), so INFINITE stores run in the background while
// other work continues. The login portal is the PRIMARY full-write mechanism; no
// API is ever required.
export const connectorPortalRouter = Router();

const tenant = (req: Request, res: Response) => requireBoundTenantIdFromRequest(req, res, { includeBody: true, includeQuery: true });
const userId = (req: Request) => String(req.body?.userId ?? req.query?.userId ?? 'operator');
const acct = (req: Request) => String(req.body?.account ?? req.query?.account ?? req.body?.domain ?? req.query?.domain ?? 'default');

function safe(res: Response, fn: () => Promise<unknown> | unknown): void {
  Promise.resolve().then(fn)
    .then((data) => res.json({ ok: true, data }))
    .catch((error) => {
      if (sendTenantAccessDenied(res, error)) return;
      res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'CONNECTOR_PORTAL_FAILED', externalActionTaken: false });
    });
}

// Whole fleet in one call: write-capability + every store instance across every provider.
connectorPortalRouter.get('/status', (req, res) => safe(res, () => {
  const t = tenant(req, res);
  return {
    ...governedBrowserWriteStatus(),
    supportedProviders: listPortalProviders(),
    instances: listLoginPortalSessions(t, Object.values(LOGIN_PORTAL_ADAPTERS)),
  };
}));

// One store's session state (provider + account/domain).
connectorPortalRouter.get('/:provider/status', (req, res) => safe(res, () => {
  const t = tenant(req, res);
  if (!getPortalAdapter(req.params.provider)) throw new Error(`UNKNOWN_PROVIDER:${req.params.provider}`);
  return loginPortalSessionState(String(req.params.provider).toLowerCase(), t, acct(req));
}));

// NON-BLOCKING open: returns immediately as AWAITING_LOGIN; a background watcher
// flips it LIVE when the operator finishes signing in.
connectorPortalRouter.post('/:provider/open', (req, res) => safe(res, async () => {
  const t = tenant(req, res);
  const adapter = getPortalAdapter(req.params.provider);
  if (!adapter) throw new Error(`UNKNOWN_PROVIDER:${req.params.provider}`);
  return openLoginPortalSession({
    provider: adapter.provider, adapter,
    domain: String(req.body?.domain ?? ''), account: String(req.body?.account ?? '') || undefined,
    tenantId: t, userId: userId(req), operatorConfirmed: req.body?.operatorConfirmed === true,
    importChromeSession: req.body?.importChromeSession === true,
    chromeProfile: String(req.body?.chromeProfile ?? '') || undefined,
  });
}));

// VIABILITY PROBE for import-session-once: how many cookies the operator's real Chrome holds for
// this provider — count only, NO decryption and NO keychain prompt. Lets the sign-in UI offer
// "reuse your Chrome login (N cookies found)" before the operator commits to the keychain approval.
connectorPortalRouter.get('/:provider/chrome-session', (req, res) => safe(res, () => {
  const t = tenant(req, res);
  const adapter = getPortalAdapter(req.params.provider);
  if (!adapter) throw new Error(`UNKNOWN_PROVIDER:${req.params.provider}`);
  if (!chromeSessionImportSupported()) return { supported: false, count: 0, reason: 'unsupported_platform' };
  const profile = String(req.query?.chromeProfile ?? '') || undefined;
  const host = (() => { try { return new URL(adapter.adminUrl({ domain: String(req.query?.domain ?? '') })).hostname; } catch { return ''; } })();
  const merchantDomain = String(req.query?.domain ?? '');
  const probe = probeChromeCookieCount(host || merchantDomain, { profile });
  // Fold in the merchant's own domain (e.g. a Shopify shop host) when it differs from the admin host.
  const extra = merchantDomain && host && !host.includes(merchantDomain) ? probeChromeCookieCount(merchantDomain, { profile }) : null;
  return { supported: true, count: probe.count + (extra?.count ?? 0), domainScope: probe.domainScope, profile: probe.profile, reason: probe.reason };
}));

// propose→confirm→execute a governed write through a store's login session.
connectorPortalRouter.post('/:provider/write', (req, res) => safe(res, async () => {
  const t = tenant(req, res);
  const adapter = getPortalAdapter(req.params.provider);
  if (!adapter) throw new Error(`UNKNOWN_PROVIDER:${req.params.provider}`);
  return driveGovernedWrite({
    provider: adapter.provider, adapter,
    action: String(req.body?.action ?? ''), params: (req.body?.params ?? {}) as Record<string, unknown>,
    domain: String(req.body?.domain ?? ''), account: String(req.body?.account ?? '') || undefined,
    tenantId: t, userId: userId(req), operatorConfirmed: req.body?.operatorConfirmed === true,
    timeoutMs: Number(req.body?.timeoutMs) || undefined,
  });
}));
